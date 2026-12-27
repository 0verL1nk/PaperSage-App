import Foundation

enum DraftError: LocalizedError, Equatable {
    case unsupported, tooLarge, encoding, mixedLines, unavailable
    case write, uncertain, conflict, damaged, editLimit, invalidEdit

    var errorDescription: String? {
        switch self {
        case .unsupported: return "请选择 .txt 或 .tex 文件。原文件没有改动。"
        case .tooLarge: return "文件超过 1 MB。请另存较小的文本再导入。"
        case .encoding: return "无法完整读取文字。请将原稿另存为 UTF-8 纯文本再导入。"
        case .mixedLines: return "原稿用了多种换行符。请另存一份，统一换行后再导入。"
        case .unavailable: return "无法读取文件。请在“文件”中确认它能打开，再重新选择。"
        case .write: return "修改还在编辑器里。请解锁手机、检查可用空间后重试。"
        case .uncertain: return "还没核实保存结果。请保留此页，重试核对。"
        case .conflict: return "这份稿已有新版本。请将当前文字另存为副本。"
        case .damaged: return "无法核对这份稿的内容。已保留本机记录，请重试。"
        case .invalidEdit: return "文字中有无法保留的控制符。请撤销或移除后重试。"
        case .editLimit: return "文字超过 1 MB。请先复制多出的内容，缩短后重试。"
        }
    }
}

struct TextFile: Sendable {
    static let limit = 1024 * 1024
    private static let bom = Data([0xef, 0xbb, 0xbf])
    private let hasBOM: Bool
    private let newline: String
    var text: String

    init() {
        hasBOM = false
        newline = "\n"
        text = ""
    }

    init(bytes: Data) throws {
        guard bytes.count <= Self.limit else { throw DraftError.tooLarge }
        hasBOM = bytes.starts(with: Self.bom)
        let content = bytes.dropFirst(hasBOM ? 3 : 0)
        guard let raw = String(data: content, encoding: .utf8),
              raw.utf8.elementsEqual(content), Self.isText(raw) else { throw DraftError.encoding }

        let singles = raw.replacingOccurrences(of: "\r\n", with: "", options: .literal)
        let kinds = ["\r\n", "\r", "\n"].filter {
            ($0 == "\r\n" ? raw : singles).range(of: $0, options: .literal) != nil
        }
        guard kinds.count <= 1 else { throw DraftError.mixedLines }
        newline = kinds.first ?? "\n"
        text = Self.editorText(raw)
    }

    private static func isText(_ raw: String) -> Bool {
        !raw.utf8.contains { $0 < 32 && $0 != 9 && $0 != 10 && $0 != 13 }
    }

    static func editorText(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\r\n", with: "\n", options: .literal)
            .replacingOccurrences(of: "\r", with: "\n", options: .literal)
    }

    func encoded() throws -> Data {
        guard Self.isText(text), hasBOM || !text.utf8.starts(with: Self.bom) else {
            throw DraftError.invalidEdit
        }
        let normalized = Self.editorText(text)
        let raw = normalized.replacingOccurrences(of: "\n", with: newline, options: .literal)
        guard raw.utf8.count <= Self.limit - (hasBOM ? 3 : 0) else { throw DraftError.editLimit }
        var data = hasBOM ? Self.bom : Data()
        data.append(contentsOf: raw.utf8)
        return data
    }

    // UITextView coordinates are in the visible (BOM-free, LF) UTF-16 string.
    // Never look for a similar sentence when the persisted range is unusable.
    func checked(_ range: NSRange) -> NSRange? {
        let count = text.utf16.count
        guard range.location >= 0, range.location <= count,
              range.length >= 0, range.length <= count - range.location,
              let bounds = Range(range, in: text),
              bounds.lowerBound == text.endIndex || text.indices.contains(bounds.lowerBound),
              bounds.upperBound == text.endIndex || text.indices.contains(bounds.upperBound)
        else { return nil }
        return range
    }
}

struct Revision: Sendable, Equatable {
    let value: Int64
    let seal: String
    static let new = Revision(value: 0, seal: "")
}

struct Draft: Identifiable, Sendable {
    let id: UUID
    let name: String
    var file: TextFile
    var selection: NSRange?
    var base: Revision
    var number: Int64?

    init(id: UUID = UUID(), name: String = "", file: TextFile = TextFile(),
         selection: NSRange? = NSRange(location: 0, length: 0), base: Revision = .new,
         number: Int64? = nil) {
        self.id = id
        self.name = name
        self.file = file
        self.selection = selection
        self.base = base
        self.number = number
    }

    var title: String { name.isEmpty ? "无标题" : name }

    func copy() -> Draft {
        Draft(name: name, file: file, selection: selection)
    }
}

struct Recent: Identifiable, Sendable {
    let id: UUID
    let name: String
    let number: Int64
    let revision: Int64
    let date: Date
    var title: String { name.isEmpty ? "无标题" : name }
}

struct Change: Sendable {
    let draft: Draft
    let sequence: Int
    let stamp: Int64
}

struct Receipt: Sendable {
    let id: UUID
    let sequence: Int
    let revision: Revision
    let number: Int64
}

protocol DraftSaving: Sendable {
    func save(_ change: Change) async throws -> Receipt
}
