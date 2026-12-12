package references

import (
	"context"
	"sort"
	"strings"

	"github.com/google/uuid"

	"github.com/0verL1nk/GraduateProject/server/internal/httpapi"
	"github.com/0verL1nk/GraduateProject/server/internal/latex"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// usage 是纯语法扫描：只认 \cite 家族的 {key1,key2} 实参，不做任何语义判断。
// 这正是「哪些文献被正文引用」的确定性事实来源，用于删除确认与未引用统计。

type citeLocation struct {
	File string `json:"file"`
	Line int    `json:"line"`
}

type usageItem struct {
	CiteKey     string         `json:"citeKey"`
	ReferenceID string         `json:"referenceId,omitempty"`
	Title       string         `json:"title,omitempty"`
	Locations   []citeLocation `json:"locations"`
}

type usageResponse struct {
	Cited    []usageItem `json:"cited"`
	Uncited  []usageItem `json:"uncited"`
	Dangling []usageItem `json:"dangling"`
}

var citeCommands = map[string]bool{
	"cite": true, "citep": true, "citet": true, "citealp": true, "citealt": true,
	"citeauthor": true, "citeyear": true, "citeyearpar": true, "citenum": true,
	"nocite": true, "parencite": true, "textcite": true, "autocite": true, "footcite": true,
}

func isASCIILetter(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z')
}

// lineStarts 返回每行起始偏移，供位置→行号二分查找。
func lineStarts(text string) []int {
	starts := []int{0}
	for i := 0; i < len(text); i++ {
		if text[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	return starts
}

func lineOf(starts []int, pos int) int {
	lo, hi := 0, len(starts)-1
	for lo < hi {
		mid := (lo + hi + 1) / 2
		if starts[mid] <= pos {
			lo = mid
		} else {
			hi = mid - 1
		}
	}
	return lo + 1
}

// scanCiteKeys 返回 citeKey → 出现位置（不含文件名，由调用方补）。
func scanCiteKeys(text string) map[string][]citeLocation {
	out := map[string][]citeLocation{}
	starts := lineStarts(text)
	for i := 0; i < len(text); i++ {
		if text[i] != '\\' {
			continue
		}
		j := i + 1
		nameStart := j
		for j < len(text) && isASCIILetter(text[j]) {
			j++
		}
		name := text[nameStart:j]
		if !citeCommands[name] {
			continue
		}
		if j < len(text) && text[j] == '*' {
			j++
		}
		for k := 0; k < 2 && j < len(text) && text[j] == '['; k++ {
			close := strings.IndexByte(text[j:], ']')
			if close < 0 {
				break
			}
			j += close + 1
		}
		if j >= len(text) || text[j] != '{' {
			i = j
			continue
		}
		close := matchBrace(text, j, len(text))
		if close < 0 {
			break
		}
		line := lineOf(starts, i)
		for _, key := range strings.Split(text[j+1:close], ",") {
			key = strings.TrimSpace(key)
			if key == "" || key == "*" || strings.ContainsAny(key, " \t\r\n") {
				continue
			}
			out[key] = append(out[key], citeLocation{Line: line})
		}
		i = close
	}
	return out
}

// Usage 扫描项目内全部 LaTeX 文件，按 cite_key 汇总引用位置。
// referenceID 非空时只返回该条文献的结果（删除确认弹窗使用）。
func (s *Service) Usage(ctx context.Context, uid, projectID store.UUID, referenceID string) (*usageResponse, error) {
	if err := s.loadOwnedProject(ctx, uid, projectID); err != nil {
		return nil, err
	}

	var only *store.ProjectReference
	if strings.TrimSpace(referenceID) != "" {
		id, err := uuid.Parse(referenceID)
		if err != nil {
			return nil, httpapi.NotFound("Reference")
		}
		only, err = s.loadReference(ctx, projectID, store.UUID{UUID: id})
		if err != nil {
			return nil, err
		}
	}

	files, err := s.Files.LoadTextContents(ctx, projectID.UUID, 4)
	if err != nil {
		return nil, err
	}

	locations := map[string][]citeLocation{}
	for _, file := range files {
		path, content := file[0], file[1]
		if !strings.HasSuffix(strings.ToLower(path), ".tex") {
			continue
		}
		text := latex.StripLatexComments(content)
		for key, locs := range scanCiteKeys(text) {
			for i := range locs {
				locs[i].File = path
			}
			locations[key] = append(locations[key], locs...)
		}
	}

	var refs []store.ProjectReference
	if only != nil {
		refs = []store.ProjectReference{*only}
	} else {
		if err := s.DB.WithContext(ctx).Where("project_id = ?", projectID).
			Order("cite_key").Find(&refs).Error; err != nil {
			return nil, err
		}
	}

	out := &usageResponse{Cited: []usageItem{}, Uncited: []usageItem{}, Dangling: []usageItem{}}
	byKey := map[string]bool{}
	for i := range refs {
		byKey[refs[i].CiteKey] = true
	}
	for i := range refs {
		ref := &refs[i]
		locs := locations[ref.CiteKey]
		if len(locs) == 0 {
			out.Uncited = append(out.Uncited, usageItem{CiteKey: ref.CiteKey, ReferenceID: ref.ID.String(), Title: ref.Title})
			continue
		}
		sort.Slice(locs, func(a, b int) bool {
			if locs[a].File != locs[b].File {
				return locs[a].File < locs[b].File
			}
			return locs[a].Line < locs[b].Line
		})
		out.Cited = append(out.Cited, usageItem{CiteKey: ref.CiteKey, ReferenceID: ref.ID.String(), Title: ref.Title, Locations: locs})
	}
	if only == nil {
		keys := make([]string, 0, len(locations))
		for key := range locations {
			if !byKey[key] {
				keys = append(keys, key)
			}
		}
		sort.Strings(keys)
		for _, key := range keys {
			out.Dangling = append(out.Dangling, usageItem{CiteKey: key, Locations: locations[key]})
		}
	}
	return out, nil
}
