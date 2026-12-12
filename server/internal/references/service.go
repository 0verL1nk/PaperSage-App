package references

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"gorm.io/gorm"

	"github.com/0verL1nk/GraduateProject/server/internal/citations"
	"github.com/0verL1nk/GraduateProject/server/internal/dto"
	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/sources"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

const (
	maxPageSize = 200
	// 导入请求体上限 1 MiB、单次 500 条，防止一次请求打爆内存与事务。
	maxImportBody    = 1 << 20
	maxImportEntries = 500
)

// Service 是参考文献库的领域服务。
//
// 权限规则与 projects/latex 一致：项目不存在或不属于当前用户一律 404，
// 不返回 403 —— projects 只有 owner_id，没有成员模型，「无权限」与
// 「不存在」不可区分，统一 404 避免泄露他人项目是否存在。
type Service struct {
	DB        *gorm.DB
	Files     *latex.FilesService
	Sources   *sources.Service
	Citations *citations.Service

	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

func NewService(db *gorm.DB, files *latex.FilesService, src *sources.Service, cit *citations.Service) *Service {
	return &Service{DB: db, Files: files, Sources: src, Citations: cit, locks: map[string]*sync.Mutex{}}
}

// lockProject 串行化同一项目的 import/sync。
// 单实例约束与 agent.ReconcileOrphanRuns 一致；多实例不在本期范围。
func (s *Service) lockProject(projectID store.UUID) func() {
	key := projectID.String()
	s.mu.Lock()
	m, ok := s.locks[key]
	if !ok {
		m = &sync.Mutex{}
		s.locks[key] = m
	}
	s.mu.Unlock()
	m.Lock()
	return m.Unlock
}

// dataError 让 409/400 也能带 data（冲突双方、当前修订号、被引用位置）。
// httpapi.APIError 只有 Code/Info，无法承载契约要求的 data。
type dataError struct {
	Status  int
	Message string
	Data    any
}

func (e *dataError) Error() string { return e.Message }

func newDataError(status int, message string, data any) *dataError {
	return &dataError{Status: status, Message: message, Data: data}
}

func errPlanRequired() error {
	return newDataError(http.StatusBadRequest, "请先预览同步/导入计划，再确认执行",
		map[string]any{"code": "plan_token_required"})
}

func errPlanStale(reason string) error {
	return newDataError(http.StatusConflict, "预览已过期：文献库在预览后有改动，请重新预览并确认",
		map[string]any{"code": "plan_stale", "reason": reason})
}

func errRevisionConflict(current int64) error {
	return newDataError(http.StatusConflict, "文件在预览后被修改，请重新预览并确认",
		map[string]any{"code": "expected_revision_conflict", "currentRevision": current})
}

// ── 归属查询 ──

func (s *Service) loadOwnedProject(ctx context.Context, uid, projectID store.UUID) error {
	var p store.Project
	err := s.DB.WithContext(ctx).Where("id = ? AND owner_id = ?", projectID, uid).First(&p).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return httpapi.NotFound("Project")
	}
	return err
}

func (s *Service) loadReference(ctx context.Context, projectID, refID store.UUID) (*store.ProjectReference, error) {
	var ref store.ProjectReference
	err := s.DB.WithContext(ctx).Where("id = ? AND project_id = ?", refID, projectID).First(&ref).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, httpapi.NotFound("Reference")
	}
	if err != nil {
		return nil, err
	}
	return &ref, nil
}

func (s *Service) loadTombstone(ctx context.Context, projectID, refID store.UUID) (*store.ProjectReference, error) {
	var ref store.ProjectReference
	err := s.DB.WithContext(ctx).Unscoped().
		Where("id = ? AND project_id = ? AND deleted_at IS NOT NULL", refID, projectID).
		First(&ref).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, httpapi.NotFound("Reference")
	}
	if err != nil {
		return nil, err
	}
	return &ref, nil
}

// activeByCiteKey 查同键活跃行；不存在返回 nil（不是错误）。
func (s *Service) activeByCiteKey(ctx context.Context, projectID store.UUID, citeKey string) (*store.ProjectReference, error) {
	var ref store.ProjectReference
	err := s.DB.WithContext(ctx).Where("project_id = ? AND cite_key = ?", projectID, citeKey).First(&ref).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &ref, nil
}

// allReferences 取项目全部引用行（含软删墓碑），按 id 升序。
// plan-v2 基线与同步判定共用这一份视图。
func (s *Service) allReferences(ctx context.Context, projectID store.UUID) ([]store.ProjectReference, error) {
	var refs []store.ProjectReference
	err := s.DB.WithContext(ctx).Unscoped().
		Where("project_id = ?", projectID).
		Order("id").
		Find(&refs).Error
	return refs, err
}

// ── 证据状态 ──

type evidence struct {
	Status string
	Code   string
}

func extractionErrorCode(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	var payload struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	return payload.Code
}

// evidenceBatch 批量解析绑定来源的抽取状态，避免列表 N+1。
func (s *Service) evidenceBatch(ctx context.Context, projectID store.UUID, refs []store.ProjectReference) (map[string]evidence, error) {
	out := map[string]evidence{}
	ids := make([]store.UUID, 0, len(refs))
	seen := map[string]bool{}
	for i := range refs {
		if refs[i].LinkedSourceID == nil {
			continue
		}
		key := refs[i].LinkedSourceID.String()
		if seen[key] {
			continue
		}
		seen[key] = true
		ids = append(ids, *refs[i].LinkedSourceID)
	}
	if len(ids) == 0 {
		return out, nil
	}

	var srcs []store.ProjectSource
	if err := s.DB.WithContext(ctx).Where("id IN ? AND project_id = ?", ids, projectID).Find(&srcs).Error; err != nil {
		return nil, err
	}
	currentRevision := map[string]int64{}
	for _, src := range srcs {
		currentRevision[src.ID.String()] = src.CurrentRevision
	}
	if len(currentRevision) == 0 {
		return out, nil
	}

	var versions []store.SourceVersion
	if err := s.DB.WithContext(ctx).Where("source_id IN ?", ids).Find(&versions).Error; err != nil {
		return nil, err
	}
	currentVersion := map[string]store.UUID{}
	for _, v := range versions {
		if currentRevision[v.SourceID.String()] == v.Revision {
			currentVersion[v.SourceID.String()] = v.ID
		}
	}

	versionIDs := make([]store.UUID, 0, len(currentVersion))
	for _, id := range currentVersion {
		versionIDs = append(versionIDs, id)
	}
	extractions := []store.SourceExtraction{}
	if len(versionIDs) > 0 {
		if err := s.DB.WithContext(ctx).
			Where("source_version_id IN ? AND extractor_version = ?", versionIDs, sources.ExtractorVersion).
			Find(&extractions).Error; err != nil {
			return nil, err
		}
	}
	byVersion := map[string]store.SourceExtraction{}
	for _, e := range extractions {
		byVersion[e.SourceVersionID.String()] = e
	}

	for _, id := range ids {
		key := id.String()
		versionID, ok := currentVersion[key]
		if !ok {
			out[key] = evidence{Status: store.ReferenceEvidenceExtracting}
			continue
		}
		ext, ok := byVersion[versionID.String()]
		if !ok {
			out[key] = evidence{Status: store.ReferenceEvidenceExtracting}
			continue
		}
		switch ext.State {
		case "ready":
			out[key] = evidence{Status: store.ReferenceEvidenceReady}
		case "failed":
			out[key] = evidence{Status: store.ReferenceEvidenceFailed, Code: extractionErrorCode(ext.ErrorJSON)}
		default:
			out[key] = evidence{Status: store.ReferenceEvidenceExtracting}
		}
	}
	return out, nil
}

func evidenceOf(ref *store.ProjectReference, batch map[string]evidence) evidence {
	if ref.LinkedSourceID == nil {
		return evidence{Status: store.ReferenceEvidenceNone}
	}
	if e, ok := batch[ref.LinkedSourceID.String()]; ok {
		return e
	}
	return evidence{Status: store.ReferenceEvidenceExtracting}
}

// ── DTO ──

// ReferenceDTO 是文献的对外表示。fields 是原始 BibTeX 字段，title/authors
// 等是它们的展示投影；bib 是可直接写盘的条文本体。
type ReferenceDTO struct {
	ID                  string            `json:"id"`
	CiteKey             string            `json:"citeKey"`
	EntryType           string            `json:"entryType"`
	Title               string            `json:"title"`
	Authors             []Author          `json:"authors"`
	Year                *int              `json:"year"`
	Venue               string            `json:"venue"`
	DOI                 string            `json:"doi"`
	ArxivID             string            `json:"arxivId"`
	Abstract            *string           `json:"abstract"`
	Fields              map[string]string `json:"fields"`
	Bib                 string            `json:"bib"`
	BibPath             string            `json:"bibPath"`
	Revision            int64             `json:"revision"`
	ImportOrigin        string            `json:"importOrigin"`
	LinkedSourceID      *string           `json:"linkedSourceId"`
	EvidenceStatus      string            `json:"evidenceStatus"`
	EvidenceErrorCode   string            `json:"evidenceErrorCode,omitempty"`
	State               string            `json:"state"`
	DeletedSeq          int64             `json:"deletedSeq"`
	CreatedAt           dto.JSONTime      `json:"createdAt"`
	UpdatedAt           dto.JSONTime      `json:"updatedAt"`
	DuplicateCandidates []DuplicateRef    `json:"duplicateCandidates,omitempty"`
}

// DuplicateRef 是同 identity_hash 的其他文献（查重候选，不自动合并）。
type DuplicateRef struct {
	ID      string `json:"id"`
	CiteKey string `json:"citeKey"`
	Title   string `json:"title"`
}

func toReferenceDTO(ref *store.ProjectReference, ev evidence) *ReferenceDTO {
	out := &ReferenceDTO{
		ID:                ref.ID.String(),
		CiteKey:           ref.CiteKey,
		EntryType:         ref.EntryType,
		Title:             ref.Title,
		Authors:           decodeAuthors(ref.AuthorsJSON),
		Year:              ref.Year,
		Venue:             ref.Venue,
		Fields:            referenceFields(ref),
		Bib:               renderReference(ref),
		BibPath:           ref.BibPath,
		Revision:          ref.Revision,
		ImportOrigin:      ref.ImportOrigin,
		EvidenceStatus:    ev.Status,
		EvidenceErrorCode: ev.Code,
		DeletedSeq:        ref.DeletedSeq,
		CreatedAt:         dto.JSONTime{Time: ref.CreatedAt},
		UpdatedAt:         dto.JSONTime{Time: ref.UpdatedAt},
		State:             store.ReferenceStateActive,
	}
	if ref.DOI != nil {
		out.DOI = *ref.DOI
	}
	if ref.ArxivID != nil {
		out.ArxivID = *ref.ArxivID
	}
	if ref.Abstract != nil {
		value := *ref.Abstract
		out.Abstract = &value
	}
	if ref.LinkedSourceID != nil {
		id := ref.LinkedSourceID.String()
		out.LinkedSourceID = &id
	}
	if ref.DeletedAt.Valid {
		out.State = store.ReferenceStateDeleted
	}
	return out
}

// ── 请求体 ──

type createRequest struct {
	CiteKey   string            `json:"citeKey"`
	EntryType string            `json:"entryType"`
	Title     string            `json:"title"`
	Authors   []Author          `json:"authors"`
	Year      *int              `json:"year"`
	Venue     string            `json:"venue"`
	DOI       string            `json:"doi"`
	ArxivID   string            `json:"arxivId"`
	Abstract  string            `json:"abstract"`
	URL       string            `json:"url"`
	Fields    map[string]string `json:"fields"`
	BibPath   string            `json:"bibPath"`
}

type patchRequest struct {
	ExpectedRevision *int64    `json:"expectedRevision"`
	CiteKey          *string   `json:"citeKey"`
	EntryType        *string   `json:"entryType"`
	Title            *string   `json:"title"`
	Authors          *[]Author `json:"authors"`
	Year             *int      `json:"year"`
	Venue            *string   `json:"venue"`
	DOI              *string   `json:"doi"`
	ArxivID          *string   `json:"arxivId"`
	Abstract         *string   `json:"abstract"`
	BibPath          *string   `json:"bibPath"`
	// Fields 直接覆盖/删除 BibTeX 字段；值为 null 表示删除该字段。
	Fields map[string]*string `json:"fields"`
}

type listQuery struct {
	State    string
	Q        string
	Year     *int
	Linked   *bool
	Uncited  bool
	Page     int
	PageSize int
}

type listResponse struct {
	Items    []*ReferenceDTO `json:"items"`
	Total    int64           `json:"total"`
	Page     int             `json:"page"`
	PageSize int             `json:"pageSize"`
}

// ── 校验 ──

func validDOI(doi string) bool {
	v := CleanDOI(doi)
	if v == "" {
		return true
	}
	if !strings.HasPrefix(v, "10.") || !strings.Contains(v, "/") {
		return false
	}
	for _, r := range v {
		if unicode.IsSpace(r) {
			return false
		}
	}
	return len(v) <= 128
}

func validArxivID(id string) bool {
	v := CleanArxiv(id)
	if v == "" {
		return true
	}
	if len(v) > 64 {
		return false
	}
	for _, r := range v {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '/' || r == '-' {
			continue
		}
		return false
	}
	return true
}

func buildFieldsFromCreate(req createRequest) (map[string]string, error) {
	fields := map[string]string{}
	for name, value := range req.Fields {
		lower := strings.ToLower(strings.TrimSpace(name))
		if !validFieldName(lower) {
			return nil, httpapi.BadRequest("BibTeX 字段名不合法：" + name)
		}
		fields[lower] = value
	}
	if title := strings.TrimSpace(req.Title); title != "" {
		fields["title"] = EscapeBibTeX(title)
	}
	if len(req.Authors) > 0 {
		fields["author"] = EscapeBibTeX(FormatAuthors(req.Authors))
	}
	if req.Year != nil {
		fields["year"] = strconv.Itoa(*req.Year)
	}
	if venue := strings.TrimSpace(req.Venue); venue != "" {
		escaped := EscapeBibTeX(venue)
		if isProceedingsType(req.EntryType) {
			fields["booktitle"] = escaped
		} else {
			fields["journal"] = escaped
		}
	}
	if doi := CleanDOI(req.DOI); doi != "" {
		fields["doi"] = doi
	}
	if arxivID := CleanArxiv(req.ArxivID); arxivID != "" {
		fields["eprint"] = arxivID
		fields["archiveprefix"] = "arXiv"
	}
	if abstract := strings.TrimSpace(req.Abstract); abstract != "" {
		fields["abstract"] = EscapeBibTeX(abstract)
	}
	if url := strings.TrimSpace(req.URL); url != "" {
		fields["url"] = url
	}
	return fields, nil
}

func isProceedingsType(entryType string) bool {
	switch strings.ToLower(strings.TrimSpace(entryType)) {
	case "inproceedings", "conference", "proceedings", "incollection":
		return true
	}
	return false
}

func validateCreate(req createRequest) error {
	if !IsValidCiteKey(req.CiteKey) {
		return httpapi.BadRequest("引用键只允许字母、数字与 . _ : -，长度 2–64")
	}
	if strings.TrimSpace(req.Title) == "" {
		return httpapi.BadRequest("标题不能为空")
	}
	if len([]rune(req.Title)) > 500 {
		return httpapi.BadRequest("标题超过 500 字")
	}
	if req.Year != nil && (*req.Year < 1000 || *req.Year > 9999) {
		return httpapi.BadRequest("年份需为 1000–9999 的四位数字")
	}
	if !validDOI(req.DOI) {
		return httpapi.BadRequest("DOI 格式不正确，应形如 10.1145/xxxxx")
	}
	if !validArxivID(req.ArxivID) {
		return httpapi.BadRequest("arXiv 编号格式不正确")
	}
	return nil
}

// ── CRUD ──

func (s *Service) Create(ctx context.Context, uid, projectID store.UUID, req createRequest) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	if err := validateCreate(req); err != nil {
		return nil, err
	}
	existing, err := s.activeByCiteKey(ctx, projectID, req.CiteKey)
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return nil, citeKeyConflict(existing)
	}
	fields, err := buildFieldsFromCreate(req)
	if err != nil {
		return nil, err
	}

	ref := &store.ProjectReference{
		ProjectID:    projectID,
		BibPath:      strings.TrimSpace(req.BibPath),
		ImportOrigin: store.ReferenceOriginManual,
		CreatedBy:    &uid,
		Revision:     1,
	}
	applyReferenceFields(ref, req.EntryType, req.CiteKey, fields)
	if err := s.DB.WithContext(ctx).Create(ref).Error; err != nil {
		if isUniqueViolation(err) {
			return nil, httpapi.BadRequest("引用键已被占用，请换一个")
		}
		return nil, err
	}
	out := toReferenceDTO(ref, evidence{Status: store.ReferenceEvidenceNone})
	candidates, err := s.duplicateCandidates(ctx, projectID, ref)
	if err != nil {
		return nil, err
	}
	out.DuplicateCandidates = candidates
	return out, nil
}

func citeKeyConflict(existing *store.ProjectReference) error {
	return newDataError(http.StatusConflict, "引用键已被同一文献库中的另一条文献使用", map[string]any{
		"code": "cite_key_conflict",
		"existing": map[string]any{
			"id": existing.ID.String(), "citeKey": existing.CiteKey, "title": existing.Title,
		},
	})
}

// duplicateCandidates 返回同 identity_hash 的其他活跃文献，仅作提示。
func (s *Service) duplicateCandidates(ctx context.Context, projectID store.UUID, ref *store.ProjectReference) ([]DuplicateRef, error) {
	var others []store.ProjectReference
	if err := s.DB.WithContext(ctx).
		Where("project_id = ? AND identity_hash = ? AND id <> ?", projectID, ref.IdentityHash, ref.ID).
		Limit(10).Find(&others).Error; err != nil {
		return nil, err
	}
	out := make([]DuplicateRef, 0, len(others))
	for _, o := range others {
		out = append(out, DuplicateRef{ID: o.ID.String(), CiteKey: o.CiteKey, Title: o.Title})
	}
	return out, nil
}

func (s *Service) Get(ctx context.Context, uid, projectID, refID store.UUID) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	batch, err := s.evidenceBatch(ctx, projectID, []store.ProjectReference{*ref})
	if err != nil {
		return nil, err
	}
	return toReferenceDTO(ref, evidenceOf(ref, batch)), nil
}

func (s *Service) List(ctx context.Context, uid, projectID store.UUID, q listQuery) (*listResponse, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	if q.Page <= 0 {
		q.Page = 1
	}
	if q.PageSize <= 0 {
		q.PageSize = 50
	}
	if q.PageSize > maxPageSize {
		q.PageSize = maxPageSize
	}

	query := s.DB.WithContext(ctx).Model(&store.ProjectReference{}).Where("project_id = ?", projectID)
	switch q.State {
	case "deleted":
		query = s.DB.WithContext(ctx).Unscoped().Model(&store.ProjectReference{}).
			Where("project_id = ? AND deleted_at IS NOT NULL", projectID)
	case "all":
		query = s.DB.WithContext(ctx).Unscoped().Model(&store.ProjectReference{}).Where("project_id = ?", projectID)
	}
	if keyword := strings.TrimSpace(q.Q); keyword != "" {
		like := "%" + strings.ToLower(keyword) + "%"
		query = query.Where("(LOWER(title) LIKE ? OR LOWER(cite_key) LIKE ?)", like, like)
	}
	if q.Year != nil {
		query = query.Where("year = ?", *q.Year)
	}
	if q.Linked != nil {
		if *q.Linked {
			query = query.Where("linked_source_id IS NOT NULL")
		} else {
			query = query.Where("linked_source_id IS NULL")
		}
	}
	if q.Uncited {
		usage, err := s.Usage(ctx, uid, projectID, "")
		if err != nil {
			return nil, err
		}
		if len(usage.Uncited) == 0 {
			return &listResponse{Items: []*ReferenceDTO{}, Total: 0, Page: q.Page, PageSize: q.PageSize}, nil
		}
		keys := make([]string, 0, len(usage.Uncited))
		for _, item := range usage.Uncited {
			keys = append(keys, item.CiteKey)
		}
		query = query.Where("cite_key IN ?", keys)
	}

	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, err
	}
	var refs []store.ProjectReference
	if err := query.Order("cite_key").Offset((q.Page - 1) * q.PageSize).Limit(q.PageSize).Find(&refs).Error; err != nil {
		return nil, err
	}
	batch, err := s.evidenceBatch(ctx, projectID, refs)
	if err != nil {
		return nil, err
	}
	items := make([]*ReferenceDTO, 0, len(refs))
	for i := range refs {
		items = append(items, toReferenceDTO(&refs[i], evidenceOf(&refs[i], batch)))
	}
	return &listResponse{Items: items, Total: total, Page: q.Page, PageSize: q.PageSize}, nil
}

func (s *Service) Patch(ctx context.Context, uid, projectID, refID store.UUID, req patchRequest) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	if req.ExpectedRevision == nil {
		return nil, httpapi.BadRequest("缺少当前版本号：请先读取文献最新状态，再提交修改")
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	if ref.Revision != *req.ExpectedRevision {
		return nil, errRevisionConflict(ref.Revision)
	}

	fields := referenceFields(ref)
	entryType := ref.EntryType
	citeKey := ref.CiteKey

	if req.CiteKey != nil {
		if !IsValidCiteKey(*req.CiteKey) {
			return nil, httpapi.BadRequest("引用键只允许字母、数字与 . _ : -，长度 2–64")
		}
		if *req.CiteKey != citeKey {
			other, err := s.activeByCiteKey(ctx, projectID, *req.CiteKey)
			if err != nil {
				return nil, err
			}
			if other != nil {
				return nil, citeKeyConflict(other)
			}
		}
		citeKey = *req.CiteKey
	}
	if req.EntryType != nil {
		entryType = *req.EntryType
	}
	if req.Title != nil {
		if strings.TrimSpace(*req.Title) == "" {
			return nil, httpapi.BadRequest("标题不能为空")
		}
		if len([]rune(*req.Title)) > 500 {
			return nil, httpapi.BadRequest("标题超过 500 字")
		}
		fields["title"] = EscapeBibTeX(strings.TrimSpace(*req.Title))
	}
	if req.Authors != nil {
		fields["author"] = EscapeBibTeX(FormatAuthors(*req.Authors))
	}
	if req.Year != nil {
		if *req.Year == 0 {
			delete(fields, "year")
		} else {
			if *req.Year < 1000 || *req.Year > 9999 {
				return nil, httpapi.BadRequest("年份需为 1000–9999 的四位数字")
			}
			fields["year"] = strconv.Itoa(*req.Year)
		}
	}
	if req.Venue != nil {
		delete(fields, "journal")
		delete(fields, "booktitle")
		if strings.TrimSpace(*req.Venue) != "" {
			venue := EscapeBibTeX(strings.TrimSpace(*req.Venue))
			if isProceedingsType(entryType) {
				fields["booktitle"] = venue
			} else {
				fields["journal"] = venue
			}
		}
	}
	if req.DOI != nil {
		if !validDOI(*req.DOI) {
			return nil, httpapi.BadRequest("DOI 格式不正确，应形如 10.1145/xxxxx")
		}
		if doi := CleanDOI(*req.DOI); doi != "" {
			fields["doi"] = doi
		} else {
			delete(fields, "doi")
		}
	}
	if req.ArxivID != nil {
		if !validArxivID(*req.ArxivID) {
			return nil, httpapi.BadRequest("arXiv 编号格式不正确")
		}
		if arxivID := CleanArxiv(*req.ArxivID); arxivID != "" {
			fields["eprint"] = arxivID
			fields["archiveprefix"] = "arXiv"
		} else {
			delete(fields, "eprint")
			delete(fields, "archiveprefix")
		}
	}
	if req.Abstract != nil {
		if strings.TrimSpace(*req.Abstract) == "" {
			delete(fields, "abstract")
		} else {
			fields["abstract"] = EscapeBibTeX(strings.TrimSpace(*req.Abstract))
		}
	}
	for name, value := range req.Fields {
		lower := strings.ToLower(strings.TrimSpace(name))
		if !validFieldName(lower) {
			return nil, httpapi.BadRequest("BibTeX 字段名不合法：" + name)
		}
		if value == nil {
			delete(fields, lower)
			continue
		}
		fields[lower] = *value
	}

	oldRevision := ref.Revision
	applyReferenceFields(ref, entryType, citeKey, fields)
	ref.Revision = oldRevision + 1
	if req.BibPath != nil {
		ref.BibPath = strings.TrimSpace(*req.BibPath)
	}

	res := s.DB.WithContext(ctx).Model(&store.ProjectReference{}).
		Where("id = ? AND revision = ? AND deleted_seq = ?", ref.ID, oldRevision, ref.DeletedSeq).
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
			"bib_path":      ref.BibPath,
			"identity_hash": ref.IdentityHash,
			"sync_hash":     ref.SyncHash,
			"revision":      ref.Revision,
		})
	if res.Error != nil {
		if isUniqueViolation(res.Error) {
			return nil, httpapi.BadRequest("引用键已被占用，请换一个")
		}
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		current, err := s.loadReference(ctx, projectID, refID)
		if err != nil {
			return nil, err
		}
		return nil, errRevisionConflict(current.Revision)
	}

	batch, err := s.evidenceBatch(ctx, projectID, []store.ProjectReference{*ref})
	if err != nil {
		return nil, err
	}
	return toReferenceDTO(ref, evidenceOf(ref, batch)), nil
}

func (s *Service) Delete(ctx context.Context, uid, projectID, refID store.UUID, force bool) error {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return err
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return err
	}
	if !force {
		usage, err := s.Usage(ctx, uid, projectID, ref.ID.String())
		if err != nil {
			return err
		}
		if len(usage.Cited) > 0 {
			return newDataError(http.StatusConflict,
				"该文献仍被正文引用，删除后这些 \\cite 会变成悬空引用",
				map[string]any{"code": "reference_in_use", "citations": usage.Cited[0].Locations})
		}
	}
	result := s.DB.WithContext(ctx).Delete(&store.ProjectReference{}, "id = ? AND revision = ?", ref.ID, ref.Revision)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		current, err := s.loadReference(ctx, projectID, refID)
		if err != nil {
			return err
		}
		return errRevisionConflict(current.Revision)
	}
	return nil
}

func (s *Service) Restore(ctx context.Context, uid, projectID, refID store.UUID) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	ref, err := s.loadTombstone(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	active, err := s.activeByCiteKey(ctx, projectID, ref.CiteKey)
	if err != nil {
		return nil, err
	}
	if active != nil {
		return nil, newDataError(http.StatusConflict, "同一引用键已有有效文献，恢复会撞键", map[string]any{
			"code": "cite_key_conflict",
			"existing": map[string]any{
				"id": active.ID.String(), "citeKey": active.CiteKey, "title": active.Title,
			},
		})
	}
	res := s.DB.WithContext(ctx).Unscoped().Model(&store.ProjectReference{}).
		Where("id = ? AND deleted_seq = ?", ref.ID, ref.DeletedSeq).
		Updates(map[string]any{
			"deleted_at":  nil,
			"deleted_seq": 0,
			"revision":    gorm.Expr("revision + 1"),
		})
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, errPlanStale("db_changed")
	}
	restored, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	batch, err := s.evidenceBatch(ctx, projectID, []store.ProjectReference{*restored})
	if err != nil {
		return nil, err
	}
	return toReferenceDTO(restored, evidenceOf(restored, batch)), nil
}

// BindSource 绑定 PDF 证据源。绑定后若当前版本还没有 text-v2 抽取，
// 立即触发一次（旧 v1 抽取不会被读取，页码会缺失）。
func (s *Service) BindSource(ctx context.Context, uid, projectID, refID, sourceID store.UUID) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	var src store.ProjectSource
	if err := s.DB.WithContext(ctx).
		Where("id = ? AND project_id = ?", sourceID, projectID).First(&src).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, httpapi.NotFound("Source")
		}
		return nil, err
	}

	oldRevision := ref.Revision
	res := s.DB.WithContext(ctx).Model(&store.ProjectReference{}).
		Where("id = ? AND revision = ? AND deleted_seq = ?", ref.ID, oldRevision, ref.DeletedSeq).
		Updates(map[string]any{"linked_source_id": sourceID, "revision": oldRevision + 1})
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, errRevisionConflict(oldRevision)
	}
	ref.LinkedSourceID = &sourceID
	ref.Revision = oldRevision + 1

	s.ensureExtraction(ctx, projectID, sourceID, false)
	return s.evidenceDTO(ctx, projectID, ref)
}

func (s *Service) UnbindSource(ctx context.Context, uid, projectID, refID store.UUID) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	oldRevision := ref.Revision
	res := s.DB.WithContext(ctx).Model(&store.ProjectReference{}).
		Where("id = ? AND revision = ? AND deleted_seq = ?", ref.ID, oldRevision, ref.DeletedSeq).
		Updates(map[string]any{"linked_source_id": nil, "revision": oldRevision + 1})
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, errRevisionConflict(oldRevision)
	}
	ref.LinkedSourceID = nil
	ref.Revision = oldRevision + 1
	return toReferenceDTO(ref, evidence{Status: store.ReferenceEvidenceNone}), nil
}

// Reindex 幂等重抽取当前来源版本；失败原因写进 source_extractions.error_json，
// 由 evidenceStatus/evidenceErrorCode 暴露，不吞掉。
func (s *Service) Reindex(ctx context.Context, uid, projectID, refID store.UUID) (*ReferenceDTO, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	ref, err := s.loadReference(ctx, projectID, refID)
	if err != nil {
		return nil, err
	}
	if ref.LinkedSourceID == nil {
		return nil, newDataError(http.StatusConflict, "该文献还没有绑定 PDF 来源，无法重建页码索引", nil)
	}
	s.ensureExtraction(ctx, projectID, *ref.LinkedSourceID, true)
	return s.evidenceDTO(ctx, projectID, ref)
}

func (s *Service) evidenceDTO(ctx context.Context, projectID store.UUID, ref *store.ProjectReference) (*ReferenceDTO, error) {
	batch, err := s.evidenceBatch(ctx, projectID, []store.ProjectReference{*ref})
	if err != nil {
		return nil, err
	}
	return toReferenceDTO(ref, evidenceOf(ref, batch)), nil
}

// ensureExtraction 抽取当前版本。force=false 时已有 text-v2 结果直接复用；
// Reindex 传 force=true——失败态必须能靠重抽取恢复，不能被旧失败行挡住。
func (s *Service) ensureExtraction(ctx context.Context, projectID, sourceID store.UUID, force bool) {
	if s.Sources == nil {
		return
	}
	var src store.ProjectSource
	if err := s.DB.WithContext(ctx).
		Where("id = ? AND project_id = ?", sourceID, projectID).First(&src).Error; err != nil {
		return
	}
	if src.CurrentRevision <= 0 {
		return
	}
	var version store.SourceVersion
	if err := s.DB.WithContext(ctx).
		Where("source_id = ? AND revision = ?", sourceID, src.CurrentRevision).First(&version).Error; err != nil {
		return
	}
	if !force {
		var count int64
		_ = s.DB.WithContext(ctx).Model(&store.SourceExtraction{}).
			Where("source_version_id = ? AND extractor_version = ?", version.ID, sources.ExtractorVersion).
			Count(&count).Error
		if count > 0 {
			return
		}
	}
	// 抽取失败由证据状态机记录（failed + evidenceErrorCode），绑定本身不回滚。
	_ = s.Sources.ExtractVersion(ctx, projectID, version.ID)
}

// Index 是给 L2 上下文/工具用的紧凑索引。
func (s *Service) Index(ctx context.Context, uid, projectID store.UUID) ([]map[string]any, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}
	var refs []store.ProjectReference
	if err := s.DB.WithContext(ctx).Where("project_id = ?", projectID).
		Order("cite_key").Find(&refs).Error; err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0, len(refs))
	for i := range refs {
		out = append(out, map[string]any{
			"citeKey":   refs[i].CiteKey,
			"title":     refs[i].Title,
			"year":      refs[i].Year,
			"hasSource": refs[i].LinkedSourceID != nil,
		})
	}
	return out, nil
}

func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "duplicate")
}
