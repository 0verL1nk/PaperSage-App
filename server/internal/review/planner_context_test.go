package review

import (
	"encoding/json"
	"testing"

	"github.com/0verL1nk/GraduateProject/server/internal/norms"
	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

// fifteenNorms 模拟一套 15 条本科规范：4 must、8 should、3 recommended，
// 覆盖各章节，用于验证评审单元上下文与写作建议共用同一套按章裁剪。
func fifteenNorms() []norms.Entry {
	mk := func(id, binding string, sections ...string) norms.Entry {
		return norms.Entry{
			ID: id, Code: id, Version: 1, Title: "条款 " + id, Rule: "规则 " + id,
			Category: "结构", Binding: binding, Sections: sections,
		}
	}
	return []norms.Entry{
		mk("M1", store.NormBindingMust, norms.SectionIntro),
		mk("M2", store.NormBindingMust, norms.SectionMethod),
		mk("M3", store.NormBindingMust, norms.SectionConclusion),
		mk("M4", store.NormBindingMust), // 未限定章节：任何单元都必须给
		mk("S1", store.NormBindingShould, norms.SectionIntro),
		mk("S2", store.NormBindingShould, norms.SectionBody),
		mk("S3", store.NormBindingShould, norms.SectionConclusion),
		mk("S4", store.NormBindingShould, norms.SectionMethod),
		mk("S5", store.NormBindingShould, norms.SectionRelatedWork),
		mk("S6", store.NormBindingShould, norms.SectionAbstract),
		mk("S7", store.NormBindingShould, norms.SectionExperiment),
		mk("S8", store.NormBindingShould, norms.SectionBody),
		mk("R1", store.NormBindingRecommended, norms.SectionIntro),
		mk("R2", store.NormBindingRecommended, norms.SectionBody),
		mk("R3", store.NormBindingRecommended, norms.SectionConclusion),
	}
}

func unitNormIDs(t *testing.T, encoded []byte) []string {
	t.Helper()
	var ctx unitContextJSON
	if err := json.Unmarshal(encoded, &ctx); err != nil {
		t.Fatalf("decode unit context: %v", err)
	}
	ids := make([]string, 0, len(ctx.Norms.Entries))
	for _, entry := range ctx.Norms.Entries {
		ids = append(ids, entry.ID)
	}
	return ids
}

func hasID(ids []string, want string) bool {
	for _, id := range ids {
		if id == want {
			return true
		}
	}
	return false
}

// 验收 #1（评审侧）：must 永远全部注入；should/recommended 只注入命中本章节的。
func TestUnitContextTrimsNormsByChapter(t *testing.T) {
	pc := testContext()
	pc.norms = fifteenNorms()

	intro, _ := buildChapterUnitContext(pc, UnitOption{ID: "u1", Title: "引言", FilePaths: []string{"body/ch1.tex"}}, "norm_compliance")
	introIDs := unitNormIDs(t, intro)
	for _, must := range []string{"M1", "M2", "M3", "M4"} {
		if !hasID(introIDs, must) {
			t.Fatalf("引言单元缺少 must 条款 %s：%v", must, introIDs)
		}
	}
	for _, want := range []string{"S1", "S2", "S8", "R1", "R2"} {
		if !hasID(introIDs, want) {
			t.Fatalf("引言单元应包含 %s：%v", want, introIDs)
		}
	}
	for _, unwanted := range []string{"S3", "S4", "S5", "S6", "S7", "R3"} {
		if hasID(introIDs, unwanted) {
			t.Fatalf("引言单元不应包含 %s：%v", unwanted, introIDs)
		}
	}

	conclusion, _ := buildChapterUnitContext(pc, UnitOption{ID: "u3", Title: "结论", FilePaths: []string{"body/ch1.tex"}}, "norm_compliance")
	conclusionIDs := unitNormIDs(t, conclusion)
	for _, must := range []string{"M1", "M2", "M3", "M4"} {
		if !hasID(conclusionIDs, must) {
			t.Fatalf("结论单元缺少 must 条款 %s：%v", must, conclusionIDs)
		}
	}
	for _, want := range []string{"S3", "S2", "S8", "R3", "R2"} {
		if !hasID(conclusionIDs, want) {
			t.Fatalf("结论单元应包含 %s：%v", want, conclusionIDs)
		}
	}
	for _, unwanted := range []string{"S1", "S4", "S5", "S6", "S7", "R1"} {
		if hasID(conclusionIDs, unwanted) {
			t.Fatalf("结论单元不应包含 %s：%v", unwanted, conclusionIDs)
		}
	}
}

// 跨章单元没有「当前章节」，只注入 must，不猜任何章节专属条款。
func TestCollectionUnitContextKeepsOnlyMust(t *testing.T) {
	pc := testContext()
	pc.norms = fifteenNorms()
	encoded, _, err := buildCollectionUnitContext(pc, pc.units, "cross_section")
	if err != nil {
		t.Fatalf("buildCollectionUnitContext: %v", err)
	}
	ids := unitNormIDs(t, encoded)
	if len(ids) != 4 {
		t.Fatalf("跨章单元应只含 4 条 must，实际 %v", ids)
	}
	for _, id := range ids {
		if id[0] != 'M' {
			t.Fatalf("跨章单元混入了非 must 条款：%v", ids)
		}
	}
}
