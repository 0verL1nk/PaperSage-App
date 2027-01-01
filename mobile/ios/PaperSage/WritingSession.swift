import Foundation
import Combine

@MainActor
final class WritingSession: ObservableObject {
    enum State: Equatable { case unsaved, writing, saved, failed(DraftError) }

    @Published private(set) var state: State
    @Published private(set) var composing = false
    @Published private(set) var draft: Draft
    private let store: any DraftSaving
    private var sequence = 0
    private var savedSelection: NSRange?
    private var needsWrite: Bool
    private var delayed: Task<Void, Never>?
    private var active: Task<Void, Never>?
    private var uncertain: Change?

    init(draft: Draft, store: any DraftSaving) {
        self.draft = draft
        self.store = store
        savedSelection = draft.selection
        needsWrite = draft.base == .new && (!draft.name.isEmpty || !draft.file.text.isEmpty)
        state = draft.base == .new ? .unsaved : .saved
    }

    var message: String {
        if composing { return "选词中 · 未保存" }
        switch state {
        case .unsaved: return "未保存"
        case .writing: return "正在保存"
        case .saved: return "本机已保存"
        case .failed: return "保存失败"
        }
    }

    // Only the text view calls this. Neither a receipt nor a SwiftUI redraw
    // writes back into its text storage or changes an active marked range.
    func observe(text: String, selection: NSRange, marked: Bool) {
        if composing != marked { composing = marked }
        guard !marked else { return }
        let changed = !draft.file.text.utf8.elementsEqual(text.utf8)
        if draft.selection != selection { draft.selection = selection }
        guard changed else { return }
        draft.file.text = text
        sequence += 1
        needsWrite = true
        if case .failed = state { return }
        state = .unsaved
        delayed?.cancel()
        delayed = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: 350_000_000) } catch { return }
            await self?.flush()
        }
    }

    // One writer per editor. A concurrent background/leave request joins it.
    // The writer drains committed edits made while the previous write was away.
    @discardableResult
    func flush(explicit: Bool = false, includeSelection: Bool = false) async -> Bool {
        delayed?.cancel()
        delayed = nil
        if !explicit, case .failed = state { return false }
        if explicit && draft.base == .new { needsWrite = true }
        if includeSelection && draft.base != .new && draft.selection != savedSelection {
            needsWrite = true
        }
        if active == nil, needsWrite || uncertain != nil {
            active = Task { await self.drain() }
        }
        await active?.value
        if includeSelection, draft.base != .new, draft.selection != savedSelection,
           !needsWrite, uncertain == nil {
            return await flush(includeSelection: true)
        }
        return !composing && !needsWrite && uncertain == nil
    }

    private func drain() async {
        defer { active = nil }
        while needsWrite || uncertain != nil {
            let request = uncertain ?? Change(draft: draft, sequence: sequence,
                                              stamp: Int64(Date().timeIntervalSince1970 * 1000))
            state = request.sequence == sequence ? .writing : .unsaved
            do {
                let receipt = try await store.save(request)
                guard receipt.id == draft.id, receipt.id == request.draft.id,
                      receipt.sequence == request.sequence,
                      request.draft.base == draft.base,
                      draft.number == nil || receipt.number == draft.number,
                      receipt.revision.value == draft.base.value + 1 else {
                    throw DraftError.uncertain
                }
                uncertain = nil
                draft.base = receipt.revision
                draft.number = receipt.number
                savedSelection = request.draft.selection
                needsWrite = request.sequence != sequence
                state = needsWrite ? .unsaved : .saved
            } catch {
                let failure = error as? DraftError ?? .write
                if failure == .uncertain { uncertain = request }
                needsWrite = true
                state = .failed(failure)
                return
            }
        }
    }

    func saveSeparateCopy() async {
        guard active == nil, !composing, case .failed = state else { return }
        draft = draft.copy()
        uncertain = nil
        savedSelection = nil
        needsWrite = true
        await flush(explicit: true)
    }
}
