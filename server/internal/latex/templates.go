package latex

import (
	"context"

	"github.com/google/uuid"

	"github.com/0verL1nk/GraduateProject/server/internal/scenario"
)

// CreateTemplate 实现 projects 域的模板钩子：按项目场景物化章节骨架。
// 模板内容只来自 scenario.Profile；任一文件写入失败时删除本次已创建的文件，
// 避免项目回滚后对象存储与 latex_files 留下孤儿。
func CreateTemplate(files *FilesService) func(ctx context.Context, projectID, userID uuid.UUID, scenarioKey string) error {
	return func(ctx context.Context, projectID, userID uuid.UUID, scenarioKey string) error {
		profile, ok := scenario.Get(scenarioKey)
		if !ok {
			profile = scenario.Default()
		}
		created := make([]string, 0, len(profile.Template))
		for _, file := range profile.Template {
			if _, err := files.CreateFile(ctx, projectID, file.Path, file.Content, userID); err != nil {
				for _, path := range created {
					_ = files.DeleteFile(ctx, projectID, path, userID)
				}
				return err
			}
			created = append(created, file.Path)
		}
		return nil
	}
}
