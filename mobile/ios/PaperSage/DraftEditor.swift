import SwiftUI
import UIKit

// A fresh text view and system undo manager for each editing session.
// SwiftUI owns layout and controls, UIKit alone owns the live text buffer.
@MainActor
final class ManuscriptView: UITextView, UITextViewDelegate {
    private let history = UndoManager()
    private var marking = false
    private var lastSize: CGSize = .zero
    weak var session: WritingSession?
    var updateControls: (() -> Void)?
    override var undoManager: UndoManager? { history }

    func configure(_ session: WritingSession) {
        self.session = session
        backgroundColor = .systemBackground
        textColor = .label
        font = .preferredFont(forTextStyle: .body)
        adjustsFontForContentSizeCategory = true
        tintColor = UIColor(Color.sage)
        textContainerInset = UIEdgeInsets(top: 18, left: 15, bottom: 32, right: 15)
        keyboardDismissMode = .interactive
        smartQuotesType = .no
        smartDashesType = .no
        smartInsertDeleteType = .no
        autocorrectionType = .no
        spellCheckingType = .no
        accessibilityLabel = "正文"
        accessibilityIdentifier = "manuscript"
        text = session.draft.file.text
        if let range = session.draft.selection { selectedRange = range }
        history.levelsOfUndo = 60
        history.removeAllActions()
        delegate = self
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard lastSize != bounds.size else { return }
        lastSize = bounds.size
        if isFirstResponder, markedTextRange == nil, selectedRange.location != NSNotFound {
            scrollRangeToVisible(selectedRange)
        }
    }

    override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        marking = true
        super.setMarkedText(markedText, selectedRange: selectedRange)
        marking = false
        capture()
    }

    override func unmarkText() {
        super.unmarkText()
        capture()
    }

    func textViewDidChange(_ textView: UITextView) { capture() }
    func textViewDidChangeSelection(_ textView: UITextView) { capture() }
    func textViewDidBeginEditing(_ textView: UITextView) { updateControls?() }
    func textViewDidEndEditing(_ textView: UITextView) { capture() }

    func capture() {
        guard let session else { return }
        if marking || markedTextRange != nil {
            session.observe(text: "", selection: selectedRange, marked: true)
        } else {
            let raw = text ?? ""
            var range = selectedRange
            var visible = raw
            // A paste can contain CRLF. Map both endpoints into the LF buffer
            // without rewriting the live text view or breaking native undo.
            if raw.utf8.contains(13) {
                visible = TextFile.editorText(raw)
                if let bounds = Range(range, in: raw) {
                    let start = TextFile.editorText(String(raw[..<bounds.lowerBound])).utf16.count
                    let count = TextFile.editorText(String(raw[bounds])).utf16.count
                    range = NSRange(location: start, length: count)
                } else {
                    range = NSRange(location: NSNotFound, length: 0)
                }
            }
            session.observe(text: visible, selection: range, marked: false)
        }
        updateControls?()
    }

    func undoEdit() {
        guard markedTextRange == nil, !marking, history.canUndo else { return }
        history.undo()
        capture()
        scrollRangeToVisible(selectedRange)
    }
}

@MainActor
final class EditorControls: ObservableObject {
    weak var view: ManuscriptView?
    @Published var canUndo = false
    @Published var typing = false

    func refresh() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let view = self.view else { return }
            self.canUndo = view.undoManager?.canUndo == true
            self.typing = view.isFirstResponder
        }
    }
}

@MainActor
struct DraftEditor: UIViewRepresentable {
    let session: WritingSession
    let controls: EditorControls

    func makeUIView(context: Context) -> ManuscriptView {
        let view = ManuscriptView(frame: .zero, textContainer: nil)
        view.configure(session)
        controls.view = view
        view.updateControls = { [weak controls] in controls?.refresh() }
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        DispatchQueue.main.async { [weak view] in
            guard let view, view.window != nil else { return }
            if session.draft.name.isEmpty && session.draft.base == .new &&
                !UIAccessibility.isVoiceOverRunning {
                view.becomeFirstResponder()
            }
            if let range = session.draft.selection { view.scrollRangeToVisible(range) }
        }
        return view
    }

    func updateUIView(_ view: ManuscriptView, context: Context) {
        // No reassignment of text, attributedText or selectedRange on redraw.
    }
}
