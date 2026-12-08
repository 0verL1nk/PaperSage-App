package norms

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/store"
)

func TestNormalizeSectionsAliases(t *testing.T) {
	cases := []struct {
		in   []string
		want []string
	}{
		{[]string{"摘要"}, []string{SectionAbstract}},
		{[]string{" Abstract "}, []string{SectionAbstract}},
		{[]string{"references"}, []string{SectionReferences}},
		{[]string{"Related Work"}, []string{SectionRelatedWork}},
		{[]string{"引言", "绪论"}, []string{SectionIntro}}, // 同义去重，保持首现顺序
		{[]string{"实验", "结论", "方法"}, []string{SectionExperiment, SectionConclusion, SectionMethod}},
		{nil, []string{}},
	}
	for _, tc := range cases {
		got, err := NormalizeSections(tc.in)
		require.NoError(t, err, "输入 %v", tc.in)
		assert.Equal(t, tc.want, got, "输入 %v", tc.in)
	}
}

func TestNormalizeSectionsRejectsUnknownAndListsAllowed(t *testing.T) {
	_, err := NormalizeSections([]string{"附录"})
	require.Error(t, err)
	assert.Equal(t, 400, apiCode(t, err))
	assert.Contains(t, err.Error(), "附录")
	for _, allowed := range AllSections {
		assert.Contains(t, err.Error(), allowed, "错误信息必须列出允许值")
	}
}

func TestBuildVersionHashesNormalizedSections(t *testing.T) {
	base := entryReq("", "HASH-1")
	base.ApplicableSections = []string{"References"}
	first, err := buildVersion(base, 1, store.NormOriginUser, nil)
	require.NoError(t, err)

	alias := entryReq("", "HASH-1")
	alias.ApplicableSections = []string{" 参考文献 "}
	second, err := buildVersion(alias, 1, store.NormOriginUser, nil)
	require.NoError(t, err)

	assert.JSONEq(t, `["参考文献"]`, string(first.ApplicableSections))
	assert.Equal(t, first.ContentHash, second.ContentHash, "别名与规范值必须得到同一 content_hash")

	bad := entryReq("", "HASH-1")
	bad.ApplicableSections = []string{"附录"}
	_, err = buildVersion(bad, 1, store.NormOriginUser, nil)
	assert.Equal(t, 400, apiCode(t, err))
}

func TestUpdateEntryKeepsOldVersionSections(t *testing.T) {
	svc, db, uid, _, pid := setup(t)
	ctx := context.Background()

	pack, err := svc.CreatePack(ctx, uid, packRequest{Key: "section-pack", Name: "章节包"})
	require.NoError(t, err)
	created, err := svc.CreateEntry(ctx, uid, entryReq(pack.ID, "SEC-1"))
	require.NoError(t, err)

	update := entryUpdateRequest{entryRequest: entryReq(pack.ID, "SEC-1"), ExpectedVersion: 1}
	update.ApplicableSections = []string{"结论"}
	updated, err := svc.UpdateEntry(ctx, uid, mustUUID(t, created.ID), update)
	require.NoError(t, err)
	require.Len(t, updated.Versions, 2)
	assert.Equal(t, []string{SectionReferences}, updated.Versions[0].ApplicableSections, "旧版本内容不可被改写")
	assert.Equal(t, []string{SectionConclusion}, updated.Versions[1].ApplicableSections)

	// 历史存量：绕过写入校验，模拟旧值「附录」。
	require.NoError(t, db.Model(&store.NormVersion{}).
		Where("entry_id = ? AND version = ?", mustUUID(t, created.ID), 2).
		Update("applicable_sections", []byte(`["附录"]`)).Error)

	detail, err := svc.GetEntry(ctx, uid, mustUUID(t, created.ID))
	require.NoError(t, err)
	assert.Equal(t, []string{"附录"}, detail.Versions[1].ApplicableSections, "接口按存储原样展示历史值")

	_, err = svc.Adopt(ctx, uid, pid, adoptRequest{EntryIDs: []string{created.ID}})
	require.NoError(t, err)
	adopted, err := svc.AdoptedForProject(ctx, pid)
	require.NoError(t, err)
	require.Len(t, adopted, 1)
	assert.Equal(t, []string{SectionBody}, adopted[0].Sections, "未知历史值读取过滤时归入正文")
	assert.Equal(t, store.NormBindingMust, adopted[0].Binding)
}
