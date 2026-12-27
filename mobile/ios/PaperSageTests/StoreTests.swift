import XCTest
import CryptoKit
@testable import PaperSage

final class StoreTests: XCTestCase {
    private func shortHash(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).prefix(6).map { String(format: "%02x", $0) }.joined()
    }

    func testSameNamesAndExactReopen() async throws {
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let database = scratch.appendingPathComponent("storage")
        let store = DraftStore(directory: database)
        let cases: [(String, String, Int, String, String, String)] = [
            ("雨后记录.tex", "% 本科观察笔记\r\n周二，八人沿着原来的路线绕行。\r\n周四，八人沿着原来的路线绕行。\r\n现场笔记留待核对。\r\n",
             28, "待核\n", "ebde14a8c41f", "4b425e301056"),
            ("雨后记录.tex", "一段手稿。\n两种标识的方向不同。\n只有四人停下来看箭头。\n两种标识的方向不同。",
             29, "复看，\n", "ff11473aad03", "183b11c769c8"),
            ("临时想法.txt", "\u{feff}先记一个细节，雨停了。\n🌱e\u{301}观察者没有看清路标。\n\n",
             16, "再看，", "d656e1536123", "a2197b00a9b0"),
            ("", "", 0, "雨后🌱\n再看", "e3b0c44298fc", "2af853d6800b")
        ]
        var originals: [UUID: URL] = [:]
        var expected: [UUID: String] = [:]
        var ids: [UUID] = []
        for (n, item) in cases.enumerated() {
            let (name, raw, _, _, before, _) = item
            let dir = scratch.appendingPathComponent(String(n))
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let draft: Draft
            if name.isEmpty {
                draft = Draft()
            } else {
                let source = dir.appendingPathComponent(name)
                try Data(raw.utf8).write(to: source)
                draft = Draft(name: name, file: try ImportReader.readFile(source))
                originals[draft.id] = source
            }
            ids.append(draft.id)
            expected[draft.id] = before
            _ = try await store.save(Change(draft: draft, sequence: 0, stamp: Int64(n)))
        }
        let items = try await store.recent()
        XCTAssertEqual(Set(items.map(\.number)).count, 4)
        for (n, id) in ids.enumerated() {
            let (name, raw, offset, insert, before, after) = cases[n]
            let item = try XCTUnwrap(items.first { $0.id == id })
            var draft = try await store.load(item)
            XCTAssertEqual(draft.name, name)
            let baseline = draft.file.text
            let range = NSRange(location: offset, length: 0)
            let position = try XCTUnwrap(draft.file.checked(range))
            let changed = (baseline as NSString).replacingCharacters(in: position, with: insert)
            for (step, body) in [changed, baseline, changed].enumerated() {
                draft.file.text = body
                draft.selection = range
                expected[id] = step == 1 ? before : after
                let receipt = try await store.save(Change(draft: draft, sequence: step+1, stamp: Int64(10+step)))
                draft.base = receipt.revision
                let cold = DraftStore(directory: database)
                let all = try await cold.recent()
                XCTAssertEqual(all.count, 4)
                for row in all {
                    let copy = try await cold.load(row)
                    XCTAssertEqual(shortHash(try copy.file.encoded()), expected[row.id])
                    if row.id == id { XCTAssertEqual(copy.selection, range) }
                }
                if let source = originals[id] {
                    XCTAssertEqual(try Data(contentsOf: source), Data(raw.utf8))
                }
            }
        }
    }

    func testStaleWriteRejectedPreviousVersionBecomesNewCopy() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = DraftStore(directory: root)
        let initial = Draft()
        let baseline = Change(draft: initial, sequence: 0, stamp: 1)
        _ = try await store.save(baseline)
        let first = try await store.recent()
        var a = try await store.load(XCTUnwrap(first.first))
        var b = a
        a.file.text = "已提交"
        b.file.text = "迟到"
        _ = try await store.save(Change(draft: a, sequence: 1, stamp: 2))
        do {
            _ = try await store.save(Change(draft: b, sequence: 1, stamp: 3))
            XCTFail("stale write succeeded")
        } catch { XCTAssertEqual(error as? DraftError, .conflict) }
        let latest = try await store.recent()
        let live = try await store.load(XCTUnwrap(latest.first))
        let prior = try await store.load(XCTUnwrap(latest.first), previous: true)
        XCTAssertEqual(live.file.text, "已提交")
        XCTAssertEqual(prior.file.text, "")
        XCTAssertNotEqual(live.id, prior.id)
        XCTAssertEqual(prior.base, .new)
    }
}
