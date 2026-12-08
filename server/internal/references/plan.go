package references

import (
	"sort"
)

// PlanReference 是 planToken 基线中的一行项目文献（含软删墓碑）。
type PlanReference struct {
	ID           string `json:"id"`
	CiteKey      string `json:"citeKey"`
	Revision     int64  `json:"revision"`
	IdentityHash string `json:"identityHash"`
	SyncHash     string `json:"syncHash"`
	BibSyncHash  string `json:"bibSyncHash"`
	DeletedSeq   int64  `json:"deletedSeq"`
}

// PlanBaseline 是 plan-v2 的规范输入。字段顺序无关（CanonicalJSON 排序键）。
type PlanBaseline struct {
	V             string          `json:"v"`
	Op            string          `json:"op"`
	Strategy      string          `json:"strategy,omitempty"`
	Source        string          `json:"source,omitempty"`
	PayloadHash   string          `json:"payloadHash,omitempty"`
	ContentHash   string          `json:"contentHash,omitempty"`
	ParserVersion string          `json:"parserVersion"`
	BibPath       string          `json:"bibPath"`
	FileRevision  int64           `json:"fileRevision"`
	References    []PlanReference `json:"references"`
}

// PlanToken 计算无状态基线指纹；不落库、不签名，执行前重算比对。
func PlanToken(b PlanBaseline) string {
	b.V = PlanVersion
	refs := append([]PlanReference(nil), b.References...)
	sort.Slice(refs, func(i, j int) bool { return refs[i].ID < refs[j].ID })
	b.References = refs
	return HashOf(PlanVersion, string(CanonicalJSON(b)))
}

// PayloadHash 绑定导入请求输入。
func PayloadHash(source, identifier, content, bibPath string) string {
	return HashOf(PayloadVersion, string(CanonicalJSON(map[string]any{
		"source": source, "identifier": identifier, "content": content, "bibPath": bibPath,
	})))
}

// SnapshotHash 绑定 DOI/arXiv 的规范化快照。
func SnapshotHash(resolved any) string {
	return HashOf(SnapshotVersion, string(CanonicalJSON(resolved)))
}
