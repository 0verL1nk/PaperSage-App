package scenario_test

import (
	"encoding/json"
	"flag"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/0verL1nk/GraduateProject/server/internal/scenario"
)

var updateGuestBundle = flag.Bool("update-guest-scenarios", false, "regenerate the guest scenario bundle")

// 游客工作区零云调用：场景档案与骨架必须随前端构建产物一起下发，不能等 /api/v1/scenarios。
const guestBundlePath = "../../../frontend/src/services/guest-scenarios.generated.json"

// guestBundleProfile 是 Profile 的导出形态。公开接口刻意不返回模板正文
// （TestProfileJSONOmitsTemplateBody），但游客新建项目要落地同一份骨架，所以额外导出 files。
type guestBundleProfile struct {
	scenario.Profile
	Files []scenario.TemplateFile `json:"files"`
}

func guestBundle() ([]byte, error) {
	profiles := scenario.All()
	bundle := make([]guestBundleProfile, 0, len(profiles))
	for _, profile := range profiles {
		bundle = append(bundle, guestBundleProfile{Profile: profile, Files: profile.Template})
	}
	payload, err := json.MarshalIndent(bundle, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(payload, '\n'), nil
}

// 前端游客档案是生成物：内容必须与 server/internal/scenario 完全一致，否则账号与游客会看到两套骨架。
func TestGuestScenarioBundleMatchesServerProfiles(t *testing.T) {
	want, err := guestBundle()
	require.NoError(t, err)

	if *updateGuestBundle {
		require.NoError(t, os.WriteFile(guestBundlePath, want, 0o644))
		return
	}

	got, err := os.ReadFile(guestBundlePath)
	require.NoError(t, err, "游客场景档案缺失：cd server && go test ./internal/scenario -run TestGuestScenarioBundle -update-guest-scenarios")
	require.Equal(t, string(want), strings.ReplaceAll(string(got), "\r\n", "\n"),
		"游客场景档案已过期：cd server && go test ./internal/scenario -run TestGuestScenarioBundle -update-guest-scenarios")
}
