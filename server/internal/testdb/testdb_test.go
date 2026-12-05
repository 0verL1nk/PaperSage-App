package testdb

import (
	"strings"
	"testing"

	glebarez "github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	mattn "gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// 防复发 HELE-105：两个驱动认的 pragma 语法不同，只写一半会静默退回 fsync-per-commit。
// 这里对真实文件库逐一断言生效，改 Suffix 时立刻暴露。
func TestSuffixTakesEffectOnBothDrivers(t *testing.T) {
	drivers := map[string]func(string) gorm.Dialector{
		"mattn(cgo)":     mattn.Open,
		"glebarez(pure)": glebarez.Open,
	}
	for name, open := range drivers {
		t.Run(name, func(t *testing.T) {
			db, err := gorm.Open(open(Path(t.TempDir(), "pragma.db")),
				&gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
			require.NoError(t, err)
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { _ = sqlDB.Close() })

			var mode string
			require.NoError(t, db.Raw("PRAGMA journal_mode").Scan(&mode).Error)
			assert.Equal(t, "wal", strings.ToLower(mode), "journal_mode 未生效")

			var synchronous int
			require.NoError(t, db.Raw("PRAGMA synchronous").Scan(&synchronous).Error)
			assert.Equal(t, 1, synchronous, "synchronous 未切到 NORMAL(1)")
		})
	}
}
