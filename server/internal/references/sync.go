package references

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strings"

	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 三方同步：F = 文件条目哈希，D = DB sync_hash，B = bib_sync_hash（上次双方一致时的哈希）。
// 判定与执行共用本文件的同一套函数，dryRun 携带相同 resolve 时动作与执行逐条一致。

const (
	ActionClean    = "clean"
	ActionCreate   = "create"
	ActionUpdate   = "update"
	ActionDelete   = "delete"
	ActionRestore  = "restore"
	ActionSkip     = "skip"
	ActionConflict = "conflict"
	ActionError    = "error"
)

const (
	reasonFileChanged     = "file_changed"
	reasonDBChanged       = "db_changed"
	reasonBothChanged     = "both_changed"
	reasonNotInFile       = "not_in_file"
	reasonUnmanaged       = "unmanaged"
	reasonDeletedInFile   = "deleted_in_file"
	reasonDeletedInDB     = "deleted_in_db"
	reasonCiteKeyRenamed  = "cite_key_renamed"
	reasonCiteKeyConflict = "cite_key_conflict"
	reasonInvalidEntry    = "invalid_entry"
	reasonDuplicate       = "duplicate"
)

// 冲突可选项：keep_db = 以文献库为准，use_file = 以文件为准，skip = 本次不动。
var (
	optionsBothChanged   = []string{"keep_db", "use_file", "skip"}
	optionsDeletedInFile = []string{"keep_db", "use_file", "skip"}
	optionsDeletedInDB   = []string{"keep_db", "use_file", "skip"}
	// 改名不做 use_file（会新建行、丢证据绑定），只允许显式改名或保留库内键。
	optionsRenamed = []string{"rename_db_to_file", "keep_db", "skip"}
)

type syncRequest struct {
	BibPath          string            `json:"bibPath"`
	Strategy         string            `json:"strategy"`
	DryRun           bool              `json:"dryRun"`
	ExpectedRevision *int64            `json:"expectedRevision"`
	PlanToken        string            `json:"planToken"`
	Resolve          map[string]string `json:"resolve"`
}

type syncSummary struct {
	Clean    int `json:"clean"`
	Created  int `json:"created"`
	Updated  int `json:"updated"`
	Deleted  int `json:"deleted"`
	Restored int `json:"restored"`
	Skipped  int `json:"skipped"`
	Conflict int `json:"conflict"`
	Error    int `json:"error"`
}

type syncDBView struct {
	ID          string `json:"id"`
	CiteKey     string `json:"citeKey"`
	Title       string `json:"title"`
	Year        *int   `json:"year"`
	Revision    int64  `json:"revision"`
	SyncHash    string `json:"syncHash"`
	BibSyncHash string `json:"bibSyncHash"`
	Bib         string `json:"bib"`
}

type syncFileView struct {
	Key    string `json:"key"`
	Type   string `json:"type"`
	Line   int    `json:"line"`
	Hash   string `json:"hash"`
	Broken bool   `json:"broken"`
	Bib    string `json:"bib"`
}

type syncAction struct {
	CiteKey    string        `json:"citeKey"`
	Action     string        `json:"action"`
	Reason     string        `json:"reason,omitempty"`
	DBRevision int64         `json:"dbRevision,omitempty"`
	FileLine   int           `json:"fileLine,omitempty"`
	DB         *syncDBView   `json:"db,omitempty"`
	File       *syncFileView `json:"file,omitempty"`
	Options    []string      `json:"conflictOptions,omitempty"`

	db   *dbOp
	file *fileOp
	ref  *store.ProjectReference
}

type dbOp struct {
	Kind             string // insert|update|delete|restore|touch
	Ref              *store.ProjectReference
	ExpectRevision   int64
	ExpectDeletedSeq int64
}

type fileOp struct {
	Kind  string // replace|remove|append
	Entry *BibEntry
	Text  string
}

type syncResponse struct {
	Strategy  string       `json:"strategy"`
	BibPath   string       `json:"bibPath"`
	DryRun    bool         `json:"dryRun"`
	PlanToken string       `json:"planToken,omitempty"`
	Summary   syncSummary  `json:"summary"`
	Actions   []syncAction `json:"actions"`
}

func dbView(ref *store.ProjectReference) *syncDBView {
	return &syncDBView{
		ID: ref.ID.String(), CiteKey: ref.CiteKey, Title: ref.Title, Year: ref.Year,
		Revision: ref.Revision, SyncHash: ref.SyncHash, BibSyncHash: ref.BibSyncHash,
		Bib: renderReference(ref),
	}
}

func fileView(e *BibEntry) *syncFileView {
	return &syncFileView{
		Key: e.Key, Type: e.Type, Line: e.Line, Hash: BibEntryHash(*e), Broken: e.Broken,
		Bib: RenderEntry(e.Type, e.Key, e.Fields),
	}
}

func (a *syncAction) attachDB(ref *store.ProjectReference) *syncAction {
	a.DB = dbView(ref)
	a.DBRevision = ref.Revision
	a.ref = ref
	return a
}

func (a *syncAction) attachFile(e *BibEntry) *syncAction {
	a.File = fileView(e)
	a.FileLine = e.Line
	return a
}

// fileIdentity 用与 DB 行相同的规范化函数计算文件条目身份，用于识别改名。
func fileIdentity(e *BibEntry) string {
	authors := ParseAuthors(e.Fields["author"])
	return IdentityHash(BibEntryDOI(*e), BibEntryArxiv(*e), unescapeBib(e.Fields["title"]), parseYear(e.Fields["year"]), authors)
}

// refFromFile 用文件条目构造一条待写入的 DB 行。
func refFromFile(projectID store.UUID, bibPath string, e *BibEntry, revision int64) *store.ProjectReference {
	ref := &store.ProjectReference{
		ProjectID:    projectID,
		BibPath:      bibPath,
		ImportOrigin: store.ReferenceOriginBibTeX,
		Revision:     revision,
		RawBibtex:    &e.Raw,
	}
	applyReferenceFields(ref, e.Type, e.Key, e.Fields)
	ref.BibSyncHash = ref.SyncHash
	return ref
}

// applyFileToRef 把文件内容写进已有行（保留证据绑定与创建者），返回副本。
func applyFileToRef(ref *store.ProjectReference, bibPath string, e *BibEntry) *store.ProjectReference {
	out := *ref
	out.BibPath = bibPath
	out.RawBibtex = &e.Raw
	applyReferenceFields(&out, e.Type, e.Key, e.Fields)
	out.BibSyncHash = out.SyncHash
	out.Revision = ref.Revision + 1
	return &out
}

// planSync 是同步真值表的唯一实现。返回 error 表示整次同步必须 409
// （同键不同文献、文件内重复键）。
func planSync(projectID store.UUID, bibPath, strategy string, entries []BibEntry,
	refs []store.ProjectReference, resolve map[string]string) ([]syncAction, error) {
	fileByKey := map[string]*BibEntry{}
	errorsOut := make([]syncAction, 0)
	for i := range entries {
		e := &entries[i]
		if !IsValidCiteKey(e.Key) {
			action := *actionFor(e.Key).attachFile(e)
			action.Action = ActionError
			action.Reason = reasonInvalidEntry
			errorsOut = append(errorsOut, action)
			continue
		}
		if _, exists := fileByKey[e.Key]; exists {
			return nil, newDataError(http.StatusConflict, "同一个引用键在 .bib 中出现了多次，无法判定以哪条为准", map[string]any{
				"code": reasonCiteKeyConflict, "citeKey": e.Key, "file": fileView(e),
			})
		}
		fileByKey[e.Key] = e
	}

	activeByKey := map[string]*store.ProjectReference{}
	tombByKey := map[string]*store.ProjectReference{}
	activeByIdentity := map[string]*store.ProjectReference{}
	for i := range refs {
		ref := &refs[i]
		if ref.DeletedAt.Valid {
			tombByKey[ref.CiteKey] = ref
			continue
		}
		activeByKey[ref.CiteKey] = ref
		activeByIdentity[ref.IdentityHash] = ref
	}

	keys := map[string]bool{}
	for k := range fileByKey {
		keys[k] = true
	}
	for k := range activeByKey {
		keys[k] = true
	}
	for k := range tombByKey {
		keys[k] = true
	}
	ordered := make([]string, 0, len(keys))
	for k := range keys {
		ordered = append(ordered, k)
	}
	sort.Strings(ordered)

	actions := make([]syncAction, 0, len(ordered)+len(errorsOut))
	for _, key := range ordered {
		entry := fileByKey[key]
		active := activeByKey[key]
		tomb := tombByKey[key]

		var action syncAction
		switch {
		case entry != nil && active != nil:
			if fileIdentity(entry) != active.IdentityHash {
				return nil, newDataError(http.StatusConflict, "引用键相同但文献不同，未自动改名", map[string]any{
					"code": reasonCiteKeyConflict, "citeKey": key,
					"db": dbView(active), "file": fileView(entry),
				})
			}
			action = planBothSides(strategy, bibPath, active, entry)
		case entry != nil && active == nil && tomb != nil:
			action = planDeletedInDB(strategy, bibPath, tomb, entry)
		case entry != nil && active == nil && tomb == nil:
			action = planFileOnly(strategy, projectID, bibPath, entry, fileByKey, activeByIdentity)
		default:
			if active == nil {
				continue // 两侧都已删除
			}
			action = planDBOnly(strategy, active)
		}
		applyResolution(&action, resolve[key], bibPath, entry)
		actions = append(actions, action)
	}
	actions = append(actions, errorsOut...)
	sort.Slice(actions, func(i, j int) bool { return actions[i].CiteKey < actions[j].CiteKey })
	return actions, nil
}

func actionFor(key string) *syncAction { return &syncAction{CiteKey: key} }

func planBothSides(strategy, bibPath string, ref *store.ProjectReference, entry *BibEntry) syncAction {
	action := *actionFor(entry.Key).attachDB(ref).attachFile(entry)

	fileHash := BibEntryHash(*entry)
	dbHash := ref.SyncHash
	baseHash := ref.BibSyncHash

	switch {
	case fileHash == dbHash:
		action.Action = ActionClean
		if baseHash != fileHash {
			// 双方已一致，只是上次同步没记下基线：补记，避免下次误判。
			desired := *ref
			desired.BibSyncHash = fileHash
			desired.Revision = ref.Revision + 1
			action.db = &dbOp{Kind: "touch", Ref: &desired, ExpectRevision: ref.Revision, ExpectDeletedSeq: ref.DeletedSeq}
		}
	case baseHash == dbHash:
		// 仅文件变
		if strategy == store.ReferenceSyncPush {
			action.Action = ActionConflict
			action.Reason = reasonFileChanged
			action.Options = []string{"keep_db", "use_file"}
			return action
		}
		action.Action = ActionUpdate
		action.Reason = reasonFileChanged
		action.db = &dbOp{Kind: "update", Ref: applyFileToRef(ref, bibPath, entry), ExpectRevision: ref.Revision, ExpectDeletedSeq: ref.DeletedSeq}
	case baseHash == fileHash:
		// 仅 DB 变
		if strategy == store.ReferenceSyncPull {
			action.Action = ActionSkip
			action.Reason = reasonDBChanged
			return action
		}
		action.Action = ActionUpdate
		action.Reason = reasonDBChanged
		action.file = &fileOp{Kind: "replace", Entry: entry, Text: renderReference(ref)}
	default:
		action.Action = ActionConflict
		action.Reason = reasonBothChanged
		action.Options = optionsBothChanged
	}
	return action
}

func planDeletedInDB(strategy, bibPath string, tomb *store.ProjectReference, entry *BibEntry) syncAction {
	action := *actionFor(entry.Key).attachDB(tomb).attachFile(entry)
	if strategy == store.ReferenceSyncPull {
		action.Action = ActionRestore
		action.Reason = reasonDeletedInDB
		action.db = &dbOp{Kind: "restore", Ref: applyFileToRef(tomb, bibPath, entry), ExpectDeletedSeq: tomb.DeletedSeq}
		return action
	}
	action.Action = ActionConflict
	action.Reason = reasonDeletedInDB
	action.Options = optionsDeletedInDB
	return action
}

func planFileOnly(strategy string, projectID store.UUID, bibPath string, entry *BibEntry,
	fileByKey map[string]*BibEntry, activeByIdentity map[string]*store.ProjectReference) syncAction {
	action := *actionFor(entry.Key).attachFile(entry)

	if ref, ok := activeByIdentity[fileIdentity(entry)]; ok && ref.CiteKey != entry.Key {
		action = *action.attachDB(ref)
		if _, stillInFile := fileByKey[ref.CiteKey]; stillInFile {
			// 新旧键在文件里并存：同一文献的重复条目，不改动。
			action.Action = ActionSkip
			action.Reason = reasonDuplicate
			return action
		}
		action.Action = ActionConflict
		action.Reason = reasonCiteKeyRenamed
		action.Options = optionsRenamed
		return action
	}

	if strategy == store.ReferenceSyncPush {
		action.Action = ActionSkip
		action.Reason = reasonUnmanaged
		return action
	}
	action.Action = ActionCreate
	action.db = &dbOp{Kind: "insert", Ref: refFromFile(projectID, bibPath, entry, 1)}
	return action
}

func planDBOnly(strategy string, ref *store.ProjectReference) syncAction {
	action := *actionFor(ref.CiteKey).attachDB(ref)
	if ref.BibSyncHash != "" {
		// 曾经同步过：文件侧被删。pull 跟随文件软删；push 补回；merge 交用户决定。
		switch strategy {
		case store.ReferenceSyncPull:
			action.Action = ActionDelete
			action.Reason = reasonDeletedInFile
			action.db = &dbOp{Kind: "delete", Ref: ref, ExpectRevision: ref.Revision}
			return action
		case store.ReferenceSyncPush:
			action.Action = ActionCreate
			action.Reason = reasonDeletedInFile
			action.file = &fileOp{Kind: "append", Text: renderReference(ref)}
			return action
		}
		action.Action = ActionConflict
		action.Reason = reasonDeletedInFile
		action.Options = optionsDeletedInFile
		return action
	}
	if strategy == store.ReferenceSyncPull {
		action.Action = ActionSkip
		action.Reason = reasonNotInFile
		return action
	}
	action.Action = ActionCreate
	action.Reason = reasonNotInFile
	action.file = &fileOp{Kind: "append", Text: renderReference(ref)}
	return action
}

// applyResolution 把用户选择的冲突决议展开为具体动作。
// 未提供决议时保持 conflict：dryRun 原样返回，执行阶段 409。
func applyResolution(action *syncAction, choice, bibPath string, entry *BibEntry) {
	if action.Action != ActionConflict {
		return
	}
	choice = strings.TrimSpace(choice)
	ref := action.ref
	switch action.Reason {
	case reasonBothChanged:
		switch choice {
		case "keep_db":
			action.Action = ActionUpdate
			action.Options = nil
			action.file = &fileOp{Kind: "replace", Entry: entry, Text: renderReference(ref)}
		case "use_file":
			action.Action = ActionUpdate
			action.Options = nil
			action.db = &dbOp{Kind: "update", Ref: applyFileToRef(ref, bibPath, entry), ExpectRevision: ref.Revision, ExpectDeletedSeq: ref.DeletedSeq}
		case "skip":
			action.Action = ActionSkip
			action.Options = nil
		}
	case reasonDeletedInFile:
		switch choice {
		case "keep_db":
			action.Action = ActionCreate
			action.Options = nil
			action.file = &fileOp{Kind: "append", Text: renderReference(ref)}
		case "use_file":
			action.Action = ActionDelete
			action.Options = nil
			action.db = &dbOp{Kind: "delete", Ref: ref, ExpectRevision: ref.Revision}
		case "skip":
			action.Action = ActionSkip
			action.Options = nil
		}
	case reasonDeletedInDB:
		switch choice {
		case "keep_db":
			action.Action = ActionDelete
			action.Options = nil
			action.file = &fileOp{Kind: "remove", Entry: entry}
		case "use_file":
			action.Action = ActionRestore
			action.Options = nil
			action.db = &dbOp{Kind: "restore", Ref: applyFileToRef(ref, bibPath, entry), ExpectDeletedSeq: ref.DeletedSeq}
		case "skip":
			action.Action = ActionSkip
			action.Options = nil
		}
	case reasonCiteKeyRenamed:
		switch choice {
		case "rename_db_to_file":
			action.Action = ActionUpdate
			action.Options = nil
			action.db = &dbOp{Kind: "update", Ref: applyFileToRef(ref, bibPath, entry), ExpectRevision: ref.Revision, ExpectDeletedSeq: ref.DeletedSeq}
		case "keep_db":
			action.Action = ActionUpdate
			action.Options = nil
			action.file = &fileOp{Kind: "replace", Entry: entry, Text: renderReference(ref)}
		case "skip":
			action.Action = ActionSkip
			action.Options = nil
		}
	}
}

func summarize(actions []syncAction) syncSummary {
	var s syncSummary
	for _, a := range actions {
		switch a.Action {
		case ActionClean:
			s.Clean++
		case ActionCreate:
			s.Created++
		case ActionUpdate:
			s.Updated++
		case ActionDelete:
			s.Deleted++
		case ActionRestore:
			s.Restored++
		case ActionSkip:
			s.Skipped++
		case ActionConflict:
			s.Conflict++
		case ActionError:
			s.Error++
		}
	}
	return s
}

// Sync 是 POST /references/sync 的入口：dryRun 只出计划，其余先校验 planToken 再执行。
func (s *Service) Sync(ctx context.Context, uid, projectID store.UUID, req syncRequest) (*syncResponse, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	strategy := strings.TrimSpace(req.Strategy)
	if strategy == "" {
		strategy = store.ReferenceSyncMerge
	}
	switch strategy {
	case store.ReferenceSyncPull, store.ReferenceSyncPush, store.ReferenceSyncMerge:
	default:
		return nil, httpapi.BadRequest("strategy 只支持 pull、push、merge")
	}
	bibPath := strings.TrimSpace(req.BibPath)
	if bibPath == "" {
		return nil, httpapi.BadRequest("缺少 bibPath：请指定要同步的 .bib 文件")
	}

	unlock := s.lockProject(projectID)
	defer unlock()

	raw, _, revision, err := s.Files.GetFileRaw(ctx, projectID.UUID, bibPath, uid.UUID)
	if err != nil {
		return nil, fileLookupError(err)
	}
	content := string(raw)
	entries := ParseBibEntries(bibPath, content)
	refs, err := s.allReferences(ctx, projectID)
	if err != nil {
		return nil, err
	}

	// 校验顺序：planToken 存在 → 文件版本 → 重算基线（HELE-119 v3.3 §2）。
	if !req.DryRun {
		if strings.TrimSpace(req.PlanToken) == "" {
			return nil, errPlanRequired()
		}
		if req.ExpectedRevision != nil && *req.ExpectedRevision != revision {
			return nil, errRevisionConflict(revision)
		}
	}

	actions, err := planSync(projectID, bibPath, strategy, entries, refs, req.Resolve)
	if err != nil {
		return nil, err
	}
	resp := &syncResponse{Strategy: strategy, BibPath: bibPath, DryRun: req.DryRun, Actions: actions}
	baseline := PlanBaseline{
		Op: "sync", Strategy: strategy, ParserVersion: BibParserVersion,
		BibPath: bibPath, FileRevision: revision, References: planReferences(refs),
	}

	if req.DryRun {
		resp.PlanToken = PlanToken(baseline)
		resp.Summary = summarize(actions)
		return resp, nil
	}
	if PlanToken(baseline) != strings.TrimSpace(req.PlanToken) {
		return nil, errPlanStale(reasonDBChanged)
	}

	conflicts := make([]syncAction, 0)
	for _, a := range actions {
		if a.Action == ActionConflict {
			conflicts = append(conflicts, a)
		}
	}
	if len(conflicts) > 0 {
		return nil, newDataError(http.StatusConflict,
			"存在需要确认的同步冲突，请选择保留文献库版本还是文件版本后重试",
			map[string]any{"code": "sync_conflict", "conflicts": conflicts})
	}

	if err := s.executeSync(ctx, uid, projectID, bibPath, content, revision, actions); err != nil {
		return nil, err
	}
	resp.Actions = actions
	resp.Summary = summarize(actions)
	return resp, nil
}

func fileLookupError(err error) error {
	if err == nil {
		return nil
	}
	if strings.Contains(strings.ToLower(err.Error()), "not found") {
		return httpapi.NotFound("File")
	}
	return err
}

func planReferences(refs []store.ProjectReference) []PlanReference {
	out := make([]PlanReference, 0, len(refs))
	for i := range refs {
		ref := &refs[i]
		out = append(out, PlanReference{
			ID: ref.ID.String(), CiteKey: ref.CiteKey, Revision: ref.Revision,
			IdentityHash: ref.IdentityHash, SyncHash: ref.SyncHash,
			BibSyncHash: ref.BibSyncHash, DeletedSeq: ref.DeletedSeq,
		})
	}
	return out
}

var errPlanStaleSentinel = errors.New("plan stale")

// executeSync 先提交 DB 事务，再写文件。跨存储无法原子提交：
// 写文件失败时返回 409 + partial，已提交的 DB 动作保留，下次 sync 会把
// DB 变更推回文件，不丢数据。
func (s *Service) executeSync(ctx context.Context, uid, projectID store.UUID, bibPath, content string,
	revision int64, actions []syncAction) error {
	fileOps := make([]fileOp, 0, len(actions))
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for i := range actions {
			a := &actions[i]
			if a.db != nil {
				if err := applyDBOp(tx, a.db); err != nil {
					return err
				}
			}
			if a.file != nil {
				fileOps = append(fileOps, *a.file)
			}
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, errPlanStaleSentinel) {
			return errPlanStale(reasonDBChanged)
		}
		return err
	}
	if len(fileOps) == 0 {
		return nil
	}

	updated, err := applyFileOps(content, fileOps)
	if err != nil {
		return err
	}
	expected := revision
	if _, err := s.Files.UpdateFileExpecting(ctx, projectID.UUID, bibPath, updated, uid.UUID, &expected); err != nil {
		if errors.Is(err, latex.ErrRevisionConflict) {
			return partialConflict(actions)
		}
		return err
	}

	// 文件已落地，推进 bib_sync_hash。失败只会让下次判定退化为单侧变更并自愈，
	// 不回滚已完成的写入。
	for i := range actions {
		a := &actions[i]
		if a.file == nil || a.ref == nil {
			continue
		}
		_ = s.DB.WithContext(ctx).Unscoped().Model(&store.ProjectReference{}).
			Where("id = ?", a.ref.ID).
			Update("bib_sync_hash", a.ref.SyncHash).Error
	}
	return nil
}

func partialConflict(actions []syncAction) error {
	applied := make([]syncAction, 0, len(actions))
	for _, a := range actions {
		switch a.Action {
		case ActionClean, ActionSkip, ActionConflict:
		default:
			applied = append(applied, a)
		}
	}
	return newDataError(http.StatusConflict,
		"文献库已更新，但 .bib 文件在此期间被修改，未写入文件。请重新预览后再同步一次。",
		map[string]any{"code": "expected_revision_conflict", "partial": true, "applied": applied})
}

func applyDBOp(tx *gorm.DB, op *dbOp) error {
	ref := op.Ref
	switch op.Kind {
	case "insert":
		return tx.Create(ref).Error
	case "update", "touch":
		res := tx.Model(&store.ProjectReference{}).
			Where("id = ? AND revision = ? AND deleted_seq = ?", ref.ID, op.ExpectRevision, op.ExpectDeletedSeq).
			Updates(map[string]any{
				"cite_key":      ref.CiteKey,
				"entry_type":    ref.EntryType,
				"title":         ref.Title,
				"title_norm":    ref.TitleNorm,
				"authors_json":  ref.AuthorsJSON,
				"year":          ref.Year,
				"venue":         ref.Venue,
				"doi":           ref.DOI,
				"arxiv_id":      ref.ArxivID,
				"abstract":      ref.Abstract,
				"fields_json":   ref.FieldsJSON,
				"raw_bibtex":    ref.RawBibtex,
				"bib_path":      ref.BibPath,
				"bib_sync_hash": ref.BibSyncHash,
				"identity_hash": ref.IdentityHash,
				"sync_hash":     ref.SyncHash,
				"revision":      ref.Revision,
			})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errPlanStaleSentinel
		}
		return nil
	case "delete":
		res := tx.Where("id = ? AND revision = ?", ref.ID, op.ExpectRevision).Delete(&store.ProjectReference{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errPlanStaleSentinel
		}
		return nil
	case "restore":
		res := tx.Unscoped().Model(&store.ProjectReference{}).
			Where("id = ? AND deleted_seq = ?", ref.ID, op.ExpectDeletedSeq).
			Updates(map[string]any{
				"cite_key":      ref.CiteKey,
				"entry_type":    ref.EntryType,
				"title":         ref.Title,
				"title_norm":    ref.TitleNorm,
				"authors_json":  ref.AuthorsJSON,
				"year":          ref.Year,
				"venue":         ref.Venue,
				"doi":           ref.DOI,
				"arxiv_id":      ref.ArxivID,
				"abstract":      ref.Abstract,
				"fields_json":   ref.FieldsJSON,
				"raw_bibtex":    ref.RawBibtex,
				"bib_path":      ref.BibPath,
				"bib_sync_hash": ref.BibSyncHash,
				"identity_hash": ref.IdentityHash,
				"sync_hash":     ref.SyncHash,
				"revision":      ref.Revision,
				"deleted_at":    nil,
				"deleted_seq":   0,
			})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errPlanStaleSentinel
		}
		return nil
	}
	return nil
}

// applyFileOps 按字节区间从后往前改文件，避免偏移失效；追加统一放到末尾。
func applyFileOps(content string, ops []fileOp) (string, error) {
	type edit struct {
		start, end int
		text       string
	}
	edits := make([]edit, 0, len(ops))
	appends := make([]string, 0, len(ops))
	for _, op := range ops {
		switch op.Kind {
		case "replace", "remove":
			if op.Entry == nil {
				return "", errors.New("文件条目位置缺失，请重新同步")
			}
			end := op.Entry.End
			if end < len(content) && content[end] == '\n' {
				end++
			}
			text := op.Text
			if op.Kind == "remove" {
				text = ""
			}
			edits = append(edits, edit{start: op.Entry.Start, end: end, text: text})
		case "append":
			appends = append(appends, op.Text)
		}
	}

	sort.Slice(edits, func(i, j int) bool { return edits[i].start > edits[j].start })
	for _, e := range edits {
		if e.start < 0 || e.end > len(content) || e.start > e.end {
			return "", errors.New("文件条目位置已失效，请重新同步")
		}
		content = content[:e.start] + e.text + content[e.end:]
	}
	for _, text := range appends {
		if content != "" && !strings.HasSuffix(content, "\n") {
			content += "\n"
		}
		if content != "" && !strings.HasSuffix(content, "\n\n") {
			content += "\n"
		}
		content += text
	}
	return content, nil
}
