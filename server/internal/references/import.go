package references

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/citations"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// 导入：把 BibTeX 条目或 DOI/arXiv 元数据落成结构化文献。
//
// DOI/arXiv 的预览会把上游结果规范化成 resolved 快照并给出 snapshotHash；
// 确认执行时只认这份快照，绝不再请求上游 —— 否则用户确认的内容与落库内容
// 可能不是同一份（上游元数据随时会变）。planToken 把快照、输入与 DB 基线
// 三者绑在一起，任一变化都要求重新预览。

const importActionUnchanged = "unchanged"

type resolvedReference struct {
	EntryType string            `json:"entryType"`
	CiteKey   string            `json:"citeKey"`
	Title     string            `json:"title"`
	Authors   []Author          `json:"authors"`
	Year      *int              `json:"year"`
	Venue     string            `json:"venue"`
	DOI       string            `json:"doi,omitempty"`
	ArxivID   string            `json:"arxivId,omitempty"`
	Abstract  string            `json:"abstract,omitempty"`
	Fields    map[string]string `json:"fields"`
}

type importRequest struct {
	Source       string             `json:"source"`
	Identifier   string             `json:"identifier"`
	BibPath      string             `json:"bibPath"`
	Content      string             `json:"content"`
	DryRun       bool               `json:"dryRun"`
	PlanToken    string             `json:"planToken"`
	SnapshotHash string             `json:"snapshotHash"`
	Resolved     *resolvedReference `json:"resolved"`
}

type importEntry struct {
	CiteKey   string      `json:"citeKey"`
	EntryType string      `json:"entryType"`
	Title     string      `json:"title"`
	Year      *int        `json:"year"`
	Authors   []Author    `json:"authors,omitempty"`
	Action    string      `json:"action"`
	Reason    string      `json:"reason,omitempty"`
	Message   string      `json:"message,omitempty"`
	Line      int         `json:"line,omitempty"`
	DB        *syncDBView `json:"db,omitempty"`

	op *dbOp
}

type importSummary struct {
	Created   int `json:"created"`
	Updated   int `json:"updated"`
	Unchanged int `json:"unchanged"`
	Restored  int `json:"restored"`
	Skipped   int `json:"skipped"`
	Errors    int `json:"errors"`
}

type importResponse struct {
	Source       string             `json:"source"`
	DryRun       bool               `json:"dryRun"`
	BibPath      string             `json:"bibPath,omitempty"`
	PlanToken    string             `json:"planToken,omitempty"`
	ParseHash    string             `json:"parseHash,omitempty"`
	SnapshotHash string             `json:"snapshotHash,omitempty"`
	Resolved     *resolvedReference `json:"resolved,omitempty"`
	Summary      importSummary      `json:"summary"`
	Entries      []importEntry      `json:"entries"`
}

// projectEntry 用字段集合算出结构化投影（不落库），供查重与决策使用。
func projectEntry(entryType, citeKey string, fields map[string]string) *store.ProjectReference {
	var ref store.ProjectReference
	applyReferenceFields(&ref, entryType, citeKey, fields)
	return &ref
}

// resolvedFromCitations 把上游结果转成可回放的规范化快照。
func resolvedFromCitations(entry citations.Entry, identifier string) *resolvedReference {
	key := entry.Key
	if !IsValidCiteKey(key) {
		key = fallbackCiteKey(identifier)
	}
	ref := projectEntry(entry.Type, key, entry.Fields)
	out := &resolvedReference{
		EntryType: ref.EntryType,
		CiteKey:   ref.CiteKey,
		Title:     ref.Title,
		Authors:   decodeAuthors(ref.AuthorsJSON),
		Year:      ref.Year,
		Venue:     ref.Venue,
		Fields:    referenceFields(ref),
	}
	if out.Authors == nil {
		out.Authors = []Author{}
	}
	if ref.DOI != nil {
		out.DOI = *ref.DOI
	}
	if ref.ArxivID != nil {
		out.ArxivID = *ref.ArxivID
	}
	if ref.Abstract != nil {
		out.Abstract = *ref.Abstract
	}
	return out
}

// fallbackCiteKey 在生成键不可用时给一个确定性、合法的引用键。
func fallbackCiteKey(identifier string) string {
	var b strings.Builder
	for _, r := range identifier {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '.' || r == '_' || r == ':' || r == '-':
			b.WriteRune(r)
		}
		if b.Len() >= 48 {
			break
		}
	}
	key := strings.Trim(b.String(), "._:-")
	if len(key) < 2 {
		return "ref"
	}
	return key
}

// planImport 对每个候选条目做 create/update/unchanged/restore/skip 判定。
// 同键不同文献仍按契约整次 409，不做自动改名。
func planImport(projectID store.UUID, origin, bibPath string, fromFile bool,
	entries []BibEntry, refs []store.ProjectReference) ([]importEntry, error) {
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

	out := make([]importEntry, 0, len(entries))
	for i := range entries {
		entry := &entries[i]
		item := importEntry{CiteKey: entry.Key, EntryType: entry.Type, Line: entry.Line}

		if !IsValidCiteKey(entry.Key) {
			item.Action = ActionError
			item.Reason = reasonInvalidEntry
			item.Message = "引用键不合法：只允许字母、数字和 . _ : -，长度 2–64"
			out = append(out, item)
			continue
		}
		if strings.TrimSpace(unescapeBib(entry.Fields["title"])) == "" {
			item.Action = ActionError
			item.Reason = "title_required"
			item.Message = "这条文献缺少标题，无法导入"
			out = append(out, item)
			continue
		}

		desired := projectEntry(entry.Type, entry.Key, entry.Fields)
		item.EntryType = desired.EntryType
		item.Title = desired.Title
		item.Year = desired.Year
		item.Authors = decodeAuthors(desired.AuthorsJSON)
		desired.ProjectID = projectID
		desired.ImportOrigin = origin
		desired.BibPath = bibPath
		desired.RawBibtex = &entry.Raw
		if fromFile {
			desired.BibSyncHash = desired.SyncHash
		}

		active := activeByKey[entry.Key]
		tomb := tombByKey[entry.Key]

		switch {
		case active != nil:
			if active.IdentityHash != desired.IdentityHash {
				return nil, newDataError(http.StatusConflict, "引用键相同但文献不同，请先在 .bib 中改名", map[string]any{
					"code": reasonCiteKeyConflict, "citeKey": entry.Key,
					"db": dbView(active), "incoming": item,
				})
			}
			item.DB = dbView(active)
			if active.SyncHash == desired.SyncHash {
				item.Action = importActionUnchanged
				out = append(out, item)
				continue
			}
			desired.Revision = active.Revision + 1
			item.Action = ActionUpdate
			item.op = &dbOp{Kind: "update", Ref: desired, ExpectRevision: active.Revision, ExpectDeletedSeq: active.DeletedSeq}
		case tomb != nil:
			if tomb.IdentityHash != desired.IdentityHash {
				return nil, newDataError(http.StatusConflict, "引用键与已删除文献相同但内容不同，请先在 .bib 中改名", map[string]any{
					"code": reasonCiteKeyConflict, "citeKey": entry.Key,
					"db": dbView(tomb), "incoming": item,
				})
			}
			item.DB = dbView(tomb)
			desired.Revision = tomb.Revision + 1
			item.Action = ActionRestore
			item.op = &dbOp{Kind: "restore", Ref: desired, ExpectDeletedSeq: tomb.DeletedSeq}
		default:
			if existing := activeByIdentity[desired.IdentityHash]; existing != nil {
				item.Action = ActionSkip
				item.Reason = reasonDuplicate
				item.Message = "文献库中已有同一篇文献（引用键 " + existing.CiteKey + "），未重复导入"
				item.DB = dbView(existing)
				out = append(out, item)
				continue
			}
			desired.Revision = 1
			item.Action = ActionCreate
			item.op = &dbOp{Kind: "insert", Ref: desired}
		}
		out = append(out, item)
	}
	return out, nil
}

func summarizeImport(entries []importEntry) importSummary {
	var s importSummary
	for _, e := range entries {
		switch e.Action {
		case ActionCreate:
			s.Created++
		case ActionUpdate:
			s.Updated++
		case importActionUnchanged:
			s.Unchanged++
		case ActionRestore:
			s.Restored++
		case ActionSkip:
			s.Skipped++
		case ActionError:
			s.Errors++
		}
	}
	return s
}

// Import 是 POST /references/import 的入口。
func (s *Service) Import(ctx context.Context, uid, projectID store.UUID, req importRequest) (*importResponse, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	source := strings.ToLower(strings.TrimSpace(req.Source))
	if source == "" {
		source = store.ReferenceOriginBibTeX
	}
	switch source {
	case store.ReferenceOriginBibTeX, store.ReferenceOriginDOI, store.ReferenceOriginArxiv:
	default:
		return nil, httpapi.BadRequest("source 只支持 bibtex、doi、arxiv")
	}

	unlock := s.lockProject(projectID)
	defer unlock()

	resp := &importResponse{Source: source, DryRun: req.DryRun}
	var (
		entries      []BibEntry
		bibPath      = strings.TrimSpace(req.BibPath)
		content      string
		fileRevision int64
		fromFile     bool
		identifier   string
		parseHash    string
		snapshotHash string
		resolved     *resolvedReference
		parserVer    string
		origin       string
	)

	if source == store.ReferenceOriginBibTeX {
		parserVer = BibParserVersion
		origin = store.ReferenceOriginBibTeX
		if strings.TrimSpace(req.Content) != "" {
			content = req.Content
		} else {
			if bibPath == "" {
				return nil, httpapi.BadRequest("缺少 bibPath 或 content：请指定要导入的 .bib 文件或粘贴内容")
			}
			raw, _, rev, err := s.Files.GetFileRaw(ctx, projectID.UUID, bibPath, uid.UUID)
			if err != nil {
				return nil, fileLookupError(err)
			}
			content = string(raw)
			fileRevision = rev
			fromFile = true
		}
		if len(content) > maxImportBody {
			return nil, httpapi.BadRequest("导入内容超过 1 MiB，请拆分后再导入")
		}
		entries = ParseBibEntries(bibPath, content)
		if len(entries) > maxImportEntries {
			return nil, httpapi.BadRequest("单次最多导入 500 条文献，请拆分后再导入")
		}
		if len(entries) == 0 {
			return nil, httpapi.BadRequest("没有解析到任何 BibTeX 条目，请检查文件内容")
		}
		parseHash = ParseHash(entries)
		resp.ParseHash = parseHash
	} else {
		identifier = strings.TrimSpace(req.Identifier)
		if identifier == "" {
			return nil, httpapi.BadRequest("缺少 identifier：请填写 DOI 或 arXiv 编号")
		}
		if source == store.ReferenceOriginDOI && !validDOI(identifier) {
			return nil, httpapi.BadRequest("DOI 格式不正确，例如 10.1145/3290605.3300233")
		}
		if source == store.ReferenceOriginArxiv && !validArxivID(identifier) {
			return nil, httpapi.BadRequest("arXiv 编号格式不正确，例如 2401.12345 或 hep-th/9901001")
		}
		origin = source
		parserVer = CrossrefParserVersion
		if source == store.ReferenceOriginArxiv {
			parserVer = ArxivParserVersion
		}
		if !req.DryRun && (req.Resolved == nil || strings.TrimSpace(req.SnapshotHash) == "") {
			// 契约：确认执行缺快照 → 400，不得先打上游再报错。
			return nil, errPlanRequired()
		}
		if req.Resolved != nil {
			resolved = req.Resolved
			if len(resolved.Authors) == 0 {
				resolved.Authors = []Author{}
			}
			if resolved.Fields == nil {
				resolved.Fields = map[string]string{}
			}
		} else {
			result, err := s.Citations.Resolve(ctx, uid.String(), identifier)
			if err != nil {
				return nil, err
			}
			resolved = resolvedFromCitations(result.Entry, identifier)
		}
		snapshotHash = SnapshotHash(resolved)
		if strings.TrimSpace(req.SnapshotHash) != "" && req.SnapshotHash != snapshotHash {
			// 快照被改动：确认的内容和要落库的内容不是同一份，必须重新预览。
			return nil, errPlanStale("snapshot_mismatch")
		}
		resp.SnapshotHash = snapshotHash
		resp.Resolved = resolved
		// 快照回放时用 resolved 自身构造唯一候选条目，不碰上游。
		entries = []BibEntry{{
			Key: resolved.CiteKey, Type: resolved.EntryType, Fields: resolved.Fields,
			Raw: RenderEntry(resolved.EntryType, resolved.CiteKey, resolved.Fields),
		}}
	}

	refs, err := s.allReferences(ctx, projectID)
	if err != nil {
		return nil, err
	}
	planned, err := planImport(projectID, origin, bibPath, fromFile, entries, refs)
	if err != nil {
		return nil, err
	}
	resp.Entries = planned
	resp.BibPath = bibPath

	contentHash := parseHash
	if snapshotHash != "" {
		contentHash = snapshotHash
	}
	baseline := PlanBaseline{
		Op: "import", Source: source, ParserVersion: parserVer, ContentHash: contentHash,
		PayloadHash:  PayloadHash(source, identifier, content, bibPath),
		BibPath:      bibPath,
		FileRevision: fileRevision,
		References:   planReferences(refs),
	}

	if req.DryRun {
		resp.PlanToken = PlanToken(baseline)
		resp.Summary = summarizeImport(planned)
		return resp, nil
	}
	if strings.TrimSpace(req.PlanToken) == "" {
		return nil, errPlanRequired()
	}
	if PlanToken(baseline) != strings.TrimSpace(req.PlanToken) {
		reason := reasonDBChanged
		if source == store.ReferenceOriginBibTeX {
			reason = "content_changed"
		}
		return nil, errPlanStale(reason)
	}

	conflicts := make([]importEntry, 0)
	for _, e := range planned {
		if e.Action == ActionConflict {
			conflicts = append(conflicts, e)
		}
	}
	if len(conflicts) > 0 {
		return nil, newDataError(http.StatusConflict, "存在需要确认的导入冲突，请处理后重试",
			map[string]any{"code": "import_conflict", "entries": conflicts})
	}

	if err := s.executeImport(ctx, uid, planned); err != nil {
		return nil, err
	}
	resp.Entries = planned
	resp.Summary = summarizeImport(planned)
	return resp, nil
}

func (s *Service) executeImport(ctx context.Context, uid store.UUID, entries []importEntry) error {
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for i := range entries {
			op := entries[i].op
			if op == nil {
				continue
			}
			if op.Kind == "insert" {
				op.Ref.CreatedBy = &uid
			}
			if err := applyDBOp(tx, op); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, errPlanStaleSentinel) {
		return errPlanStale(reasonDBChanged)
	}
	return err
}
