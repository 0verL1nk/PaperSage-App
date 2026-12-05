package architecture

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// 防复发 HELE-105：文件库测试必须走 internal/testdb 的 DSN 后缀。
//
// 裸路径打开 SQLite 是 journal_mode=delete + synchronous=FULL——每次提交一次
// fsync。Linux 上勉强能忍，Windows 上一次 fsync 贵一个数量级，包级测试因此
// 累积到 go test 的 10 分钟默认超时：失败的是当时正在跑的任意一个测试，栈里
// 全是 SQLite，看起来像死锁，实际只是慢（见 HELE-105）。
//
// 这个门禁只拦「新增裸文件库」这一种回退形态：豁免走 testdb.Path，或显式写出
// journal_mode / _pragma=journal_mode。
var (
	// 只认单行 `sqlite.Open(...)` 里带 `.db` 字面量的调用；`sqlite.Open(dsn)` 这类
	// 变量传参不拦（可能已经是 testdb.Path 的返回值）。
	sqliteOpenRE    = regexp.MustCompile(`sqlite\.Open\(`)
	sqliteFileRE    = regexp.MustCompile(`\.db["']`)
	journalPragmaRE = regexp.MustCompile(`journal_mode`)
	testdbPathRE    = regexp.MustCompile(`testdb\.Path\(`)
)

func checkBareSQLiteFile(filename string, src []byte) []string {
	var problems []string
	for i, line := range strings.Split(string(src), "\n") {
		if !sqliteOpenRE.MatchString(line) || !sqliteFileRE.MatchString(line) {
			continue
		}
		if journalPragmaRE.MatchString(line) || testdbPathRE.MatchString(line) {
			continue
		}
		problems = append(problems, filename+":"+strconv.Itoa(i+1)+
			`: 文件库 SQLite 未启用 WAL（用 testdb.Path 代替裸 t.TempDir()+"/x.db"，否则 Windows CI 会慢到超时）`)
	}
	return problems
}

// TestFileBackedSQLiteTestsUseWAL 扫描全部 *_test.go（本包与生成码除外），
// 把「新开一个裸文件库」变成提交即拦的门禁。
func TestFileBackedSQLiteTestsUseWAL(t *testing.T) {
	root := filepath.Join("..", "..") // server/
	var (
		scanned  int
		problems []string
	)
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			switch entry.Name() {
			case "testdata", "vendor", "node_modules":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		rel, relErr := filepath.Rel(root, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		// 本包 fixture 里写着反例；testdb 自身就是提供 DSN 的地方。
		if strings.HasPrefix(rel, "internal/architecture/") || strings.HasPrefix(rel, "internal/testdb/") {
			return nil
		}
		src, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		scanned++
		problems = append(problems, checkBareSQLiteFile(rel, src)...)
		return nil
	})
	require.NoError(t, err)
	if scanned < 100 {
		t.Fatalf("只扫描到 %d 个测试文件，门禁扫描范围可能已失效", scanned)
	}
	if len(problems) > 0 {
		t.Fatalf("文件库测试未启用 WAL：\n%s", strings.Join(problems, "\n"))
	}
}

// TestFileBackedSQLiteGuardFixtures 双向自测：裸路径必须红，testdb.Path 与
// 显式 pragma 必须绿，`:memory:` 不该被误杀。
func TestFileBackedSQLiteGuardFixtures(t *testing.T) {
	cases := []struct {
		name string
		line string
		want int
	}{
		{"裸 t.TempDir 文件库", `db, err := gorm.Open(sqlite.Open(t.TempDir()+"/x.db"), nil)`, 1},
		{"裸 filepath.Join 文件库", `db, _ := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "x.db")), nil)`, 1},
		{"testdb.Path 合法", `db, _ := gorm.Open(sqlite.Open(testdb.Path(t.TempDir(), "x.db")), nil)`, 0},
		{"显式 pragma 合法", `db, _ := gorm.Open(sqlite.Open(t.TempDir()+"/x.db?_journal_mode=WAL"), nil)`, 0},
		{"内存库不拦", `db, _ := gorm.Open(sqlite.Open(":memory:"), nil)`, 0},
		{"共享内存 DSN 不拦", `db, _ := gorm.Open(sqlite.Open("file:x?mode=memory&cache=shared"), nil)`, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := checkBareSQLiteFile("fixture_test.go", []byte(tc.line))
			require.Len(t, got, tc.want, strings.Join(got, "\n"))
		})
	}
}
