# PaperSage iOS 本机草稿

打开 `PaperSage.xcodeproj`，选择共享方案 `PaperSage`。工程面向 iOS 17 及以上，包含应用和宿主测试目标。可从空稿开始，也可通过系统文件选择器导入 UTF-8 的 TXT 或 TeX 文件。每份副本有独立身份，上限为 1 MiB。应用仅保存本机副本，不写回原文件。

**验证时请使用可再生的合成稿。** 当前没有云端同步。未完成的输入可能在进程终止后丢失。已知存储层只保留最近两次提交，单独保存光标位置可能挤掉上一份不同的正文。

## 存储与工程检查

从本目录在 Linux 上运行。需要 Python 3、C 编译器及 SQLite 开发包。

```bash
python3 Checks/check_project.py
python3 Checks/check_store.py
python3 Checks/check_previous_text.py
```

前两项核对工程引用、系统库链接配置和 SQLite 读写。最后一项依次保存初稿、修改稿和只移动光标的修改稿，并要求仍能取回初稿。已知问题解决前，此项应报告失败。

## 无签名构建

在安装了 Xcode 和相应 SDK 的 macOS 上运行。

```bash
xcodebuild -project PaperSage.xcodeproj -scheme PaperSage -configuration Debug -jobs 1 \
  -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project PaperSage.xcodeproj -scheme PaperSage -configuration Debug -jobs 1 \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build-for-testing
```

[iOS PR 工作流](../../.github/workflows/mobile-ios.yml)独立报告存储检查与编译结果。第二条命令只编译测试目标。XCTest 执行、文件访问权限、中文输入、返回和后台恢复需要另行验证。
