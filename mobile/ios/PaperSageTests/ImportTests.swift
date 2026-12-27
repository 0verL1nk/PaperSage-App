import XCTest
import UIKit
import UniformTypeIdentifiers
@testable import PaperSage

final class ImportTests: XCTestCase {
    @MainActor
    func testCancellationConsumesPickerAndIgnoresLateSelection() async {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
        let url = URL(fileURLWithPath: "unused.tex")
        var responses: [URL?] = []
        let handler = FilePicker.Coordinator { responses.append($0) }
        handler.documentPickerWasCancelled(picker)
        handler.documentPicker(picker, didPickDocumentsAt: [url])
        XCTAssertEqual(responses, [nil])
        let removed = FilePicker.Coordinator { responses.append($0) }
        FilePicker.dismantleUIViewController(picker, coordinator: removed)
        removed.documentPicker(picker, didPickDocumentsAt: [url])
        XCTAssertEqual(responses, [nil])
    }

    func testScopeIsBalancedOnlyWhenGranted() throws {
        let url = URL(fileURLWithPath: "unused.tex")
        var events: [String] = []
        func access(_ allowed: Bool, fail: Bool) throws -> Bool {
            try ImportReader.withAccess(to: url, start: { _ in
                events.append("start")
                return allowed
            }, stop: { _ in events.append("stop") }) {
                events.append("read")
                if fail { throw DraftError.encoding }
                return true
            }
        }
        XCTAssertThrowsError(try access(false, fail: false))
        XCTAssertEqual(events, ["start"])
        events = []
        XCTAssertThrowsError(try access(true, fail: true))
        XCTAssertEqual(events, ["start", "read", "stop"])
        events = []
        XCTAssertTrue(try access(true, fail: false))
        XCTAssertEqual(events, ["start", "read", "stop"])
    }

    func testUnknownSizeBoundariesShortReadAndFailure() throws {
        let n = TextFile.limit
        for count in [0, n-1, n, n+1] {
            var read = 0
            let attempt = Result {
                try ImportReader.bounded(size: nil) { capacity in
                    guard read < count else { return nil }
                    let taken = min(capacity, count - read, 8191)
                    read += taken
                    return Data(repeating: 65, count: taken)
                }
            }
            if count <= n { XCTAssertEqual(try attempt.get().encoded().count, count) }
            else { XCTAssertThrowsError(try attempt.get()) }
            XCTAssertEqual(read, count)
        }
        XCTAssertThrowsError(try ImportReader.bounded(size: n + 1) { _ in
            XCTFail("known oversized file must not be read")
            return nil
        })
        XCTAssertThrowsError(try ImportReader.bounded(size: 17) { _ in nil })
        var sent = false
        XCTAssertThrowsError(try ImportReader.bounded(size: nil) { _ in
            if sent { throw DraftError.unavailable }
            sent = true
            return Data("half".utf8)
        })
    }

    func testStrictBytesLineBreaksAndSelectionBoundaries() throws {
        for input in [Data([0x80]), Data([0xc0, 0xaf]), Data([0x00, 0x10]),
                      Data("a\r\nb\nc".utf8), Data("a\rb\nc".utf8)] {
            XCTAssertThrowsError(try TextFile(bytes: input))
        }
        for input in ["", " ", "\u{feff}", "\u{feff}行\r\n\r\n", "a\rb\r", "a\nb",
                      "\\section{研究} % 100\\%\t$α_1$ & e\u{301}\n🌱"] {
            let bytes = Data(input.utf8)
            XCTAssertEqual(try TextFile(bytes: bytes).encoded(), bytes)
        }
        let file = try TextFile(bytes: Data("🌱e\u{301}看".utf8))
        for offset in [1, 3, 8, NSNotFound] {
            XCTAssertNil(file.checked(NSRange(location: offset, length: 0)))
        }
        XCTAssertNotNil(file.checked(NSRange(location: 4, length: 1)))
    }

    func testEditedBodyNeverSilentlyTruncated() {
        var file = TextFile()
        file.text = String(repeating: "x", count: TextFile.limit + 1)
        XCTAssertThrowsError(try file.encoded()) {
            XCTAssertEqual($0 as? DraftError, .editLimit)
        }
    }
}
