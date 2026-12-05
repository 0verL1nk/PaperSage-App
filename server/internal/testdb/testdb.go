// Package testdb 提供测试用 SQLite 文件库的 DSN 后缀。
//
// 默认的 journal_mode=delete + synchronous=FULL 每次提交都 fsync 落盘。Windows
// 上一次 fsync 比 Linux 贵一个数量级：本仓 48 张表的 AutoMigrate 在 windows-latest
// 上要 ~800ms（Linux ~50ms），包级测试因此累积到 10 分钟默认超时（HELE-105）。
// WAL + synchronous=NORMAL 把 fsync 降到检查点一次，崩溃语义不变（断电最多丢最后
// 几个事务，测试不关心），实测 AutoMigrate 800ms → 52ms、单次提交 4.6ms → 0.15ms。
//
// 两个 SQLite 驱动认不同的 pragma 语法，必须同时给出：mattn/go-sqlite3 认
// `_journal_mode=` / `_synchronous=`，glebarez/sqlite 认 `_pragma=name(value)`；
// 各自会忽略对方那份。少写一份，该驱动就悄悄退回默认值，问题照旧。
package testdb

import "path/filepath"

// Suffix 追加到文件库路径后，让 mattn/go-sqlite3 与 glebarez/sqlite 都切到
// WAL + synchronous=NORMAL，并把锁等待放宽到 5s。
const Suffix = "?_busy_timeout=5000&_journal_mode=WAL&_synchronous=NORMAL" +
	"&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"

// Path 返回 dir/name 带上 Suffix 的完整 DSN，可直接交给 sqlite.Open。
func Path(dir, name string) string { return filepath.Join(dir, name) + Suffix }
