# PaperSage Android 本机草稿

这是供合成稿验证的独立 Android 工程。用 Android Studio 打开 `mobile/android`。应用支持空白起笔，也能通过系统文件选择器读取 UTF-8 的 TXT 或 TeX，在本机建立独立副本。单稿上限为 256 KiB。同名副本分别存储。

**当前没有云端同步、原件写回或导出。** 卸载或清除应用数据会丢失本机副本。未经确认的输入在进程终止后也可能丢失。验证时请使用可再生的测试文字。

## 验证

在本目录运行。需要 Python 3、JDK 17、Gradle 8.9、Android SDK Platform 35 和 Build Tools 34.0.0。最低支持 API 26。

```bash
set -eu
scratch="$(mktemp -d)"
python3 tools/check_project.py
python3 tools/check_ci.py fixtures "$scratch/cases.zip"
python3 tools/check_sql.py "$scratch/cases.zip"
gradle --no-daemon --max-workers=1 -PcaseZip="$scratch/cases.zip" :app:testDebugUnitTest
python3 tools/check_ci.py reports app/build/test-results/testDebugUnitTest
gradle --no-daemon --max-workers=1 :app:assembleDebug :app:assembleDebugAndroidTest
```

样本在临时目录中生成，覆盖同名不同稿、重复句、CRLF、BOM 和组合字符。空稿由测试直接创建。检查器要求 9 个指定的 JVM 测试都实际执行，漏测、跳过和失败均报错。SQLite 检查在宿主机执行。

[Android PR 工作流](../../.github/workflows/mobile-android.yml)只构建设备测试包。同仓 PR 验证成功后保留应用调试 APK 一天。实际文件选择、取消导入、中文选词、撤销、旋转、返回和进程重建仍需在隔离设备上检查。
