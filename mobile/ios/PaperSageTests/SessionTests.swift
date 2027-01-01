import XCTest
import UIKit
@testable import PaperSage

private actor Recorder: DraftSaving {
    enum Mode { case normal, failOnce, deferFirst, wrongID, uncertainOnce }
    private var mode: Mode
    private var gate: CheckedContinuation<Void, Never>?
    private var pending: CheckedContinuation<Void, Never>?
    private(set) var sent: [Change] = []

    init(_ mode: Mode = .normal) { self.mode = mode }

    func waitForFirst() async {
        if gate != nil { return }
        await withCheckedContinuation { pending = $0 }
    }

    func release() {
        gate?.resume()
        gate = nil
    }

    func save(_ change: Change) async throws -> Receipt {
        sent.append(change)
        let action = mode
        mode = .normal
        switch action {
        case .deferFirst:
            await withCheckedContinuation { continuation in
                gate = continuation
                pending?.resume()
                pending = nil
            }
        case .failOnce: throw DraftError.write
        case .uncertainOnce: throw DraftError.uncertain
        case .normal, .wrongID: break
        }
        return Receipt(id: action == .wrongID ? UUID() : change.draft.id, sequence: change.sequence,
                       revision: Revision(value: change.draft.base.value + 1, seal: "test"), number: 1)
    }
}

final class SessionTests: XCTestCase {
    @MainActor
    func testUntitledAndSelectionOnlyDoNotInventAnEntry() async {
        let store = Recorder()
        let session = WritingSession(draft: Draft(), store: store)
        await session.flush(includeSelection: true)
        let before = await store.sent
        XCTAssertTrue(before.isEmpty)
        await session.flush(explicit: true)
        let after = await store.sent
        XCTAssertEqual(after.count, 1)
        XCTAssertEqual(after[0].draft.file.text, "")
        XCTAssertEqual(session.state, .saved)
    }

    @MainActor
    func testMarkedTextNeverReplacesConfirmedSnapshot() async {
        let store = Recorder()
        let session = WritingSession(draft: Draft(), store: store)
        session.observe(text: "雨", selection: NSRange(location: 1, length: 0), marked: false)
        session.observe(text: "雨hou", selection: NSRange(location: 4, length: 0), marked: true)
        let left = await session.flush(includeSelection: true)
        XCTAssertFalse(left)
        XCTAssertTrue(session.composing)
        XCTAssertFalse(session.message.contains("已保存"))
        session.observe(text: "雨后", selection: NSRange(location: 2, length: 0), marked: false)
        await session.flush()
        let records = await store.sent
        XCTAssertEqual(records.map { $0.draft.file.text }, ["雨", "雨后"])
        XCTAssertEqual(session.state, .saved)
    }

    @MainActor
    func testDelayedReceiptDuringAnotherEditAndSameNameSession() async {
        let store = Recorder(.deferFirst)
        let a = WritingSession(draft: Draft(name: "雨后记录.tex"), store: store)
        let b = WritingSession(draft: Draft(name: "雨后记录.tex"), store: store)
        a.observe(text: "第一版", selection: NSRange(location: 3, length: 0), marked: false)
        let job = Task { await a.flush() }
        await store.waitForFirst()
        a.observe(text: "第二版", selection: NSRange(location: 3, length: 0), marked: false)
        XCTAssertEqual(a.state, .unsaved)
        b.observe(text: "另一稿", selection: NSRange(location: 3, length: 0), marked: false)
        await b.flush()
        await store.release()
        let finished = await job.value
        XCTAssertTrue(finished)
        let writes = await store.sent
        XCTAssertEqual(writes.map { $0.draft.file.text }, ["第一版", "另一稿", "第二版"])
        XCTAssertEqual(writes.map { $0.draft.base.value }, [0, 0, 1])
        XCTAssertEqual(a.draft.base.value, 2)
        XCTAssertEqual(b.draft.base.value, 1)
        XCTAssertEqual(b.draft.file.text, "另一稿")
    }

    @MainActor
    func testFailureRetainsBufferAndUnknownCommitReplaysFrozenBytes() async {
        for mode in [Recorder.Mode.failOnce, .uncertainOnce, .wrongID] {
            let store = Recorder(mode)
            let session = WritingSession(draft: Draft(), store: store)
            let caret = NSRange(location: 1, length: 0)
            session.observe(text: "甲", selection: caret, marked: false)
            let left = await session.flush()
            XCTAssertFalse(left)
            XCTAssertEqual(session.draft.file.text, "甲")
            XCTAssertEqual(session.draft.base.value, 0)
            XCTAssertEqual(session.state, .failed(mode == .failOnce ? .write : .uncertain))
            session.observe(text: "甲乙", selection: caret, marked: false)
            await session.flush(explicit: true)
            let writes = await store.sent
            if mode == .failOnce {
                XCTAssertEqual(writes.map { $0.draft.file.text }, ["甲", "甲乙"])
            } else {
                XCTAssertEqual(writes.map { $0.draft.file.text }, ["甲", "甲", "甲乙"])
                XCTAssertEqual(writes[0].stamp, writes[1].stamp)
            }
            XCTAssertEqual(session.state, .saved)
        }
    }

    @MainActor
    func testNativeUndoRespectsSecondSelection() async throws {
        let source = "重复句。\n分隔。\n重复句。"
        let initial = Draft(name: "雨后记录.tex", file: try TextFile(bytes: Data(source.utf8)))
        let session = WritingSession(draft: initial, store: Recorder())
        let view = ManuscriptView(frame: CGRect(x: 0, y: 0, width: 320, height: 400), textContainer: nil)
        view.configure(session)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previous = scene.windows.first { $0.isKeyWindow }
        let host = UIWindow(windowScene: scene)
        let controller = UIViewController()
        host.rootViewController = controller
        controller.view.addSubview(view)
        host.makeKeyAndVisible()
        defer {
            view.resignFirstResponder()
            host.isHidden = true
            previous?.makeKey()
        }
        XCTAssertTrue(view.becomeFirstResponder())
        let caret = NSRange(location: 9, length: 0)
        view.selectedRange = caret
        view.insertText("复看，\n")
        view.capture()
        XCTAssertEqual(session.draft.file.text, "重复句。\n分隔。\n复看，\n重复句。")
        XCTAssertTrue(view.undoManager?.canUndo == true)
        view.undoEdit()
        XCTAssertEqual(session.draft.file.text, source)
        XCTAssertEqual(view.selectedRange, caret)
        view.insertText("再看，")
        view.capture()
        await session.flush()
        XCTAssertEqual(session.draft.file.text, "重复句。\n分隔。\n再看，重复句。")
    }
}
