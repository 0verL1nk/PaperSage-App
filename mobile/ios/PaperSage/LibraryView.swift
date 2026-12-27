import SwiftUI
import UniformTypeIdentifiers
import UIKit

@MainActor
struct LibraryView: View {
    let store: DraftStore
    @Environment(\.scenePhase) private var phase
    @State private var current: WritingSession?
    @SceneStorage("lastDraftID") private var lastID = ""
    @SceneStorage("lastDraftRevision") private var lastRevision = ""
    @State private var recent: [Recent] = []
    @State private var busy: String?
    @State private var picking = false
    @State private var failure: String?
    @State private var failedItem: Recent?
    @AccessibilityFocusState private var importFocus: Bool

    var body: some View {
        ZStack {
            if let current {
                WritingView(session: current, remember: { id, revision in
                    lastID = id.uuidString
                    lastRevision = String(revision)
                }) {
                    if current.draft.base != .new {
                        lastID = current.draft.id.uuidString
                        lastRevision = String(current.draft.base.value)
                    }
                    self.current = nil
                    refresh()
                }
            } else {
                library
            }
            if phase != .active {
                Color(uiColor: .systemBackground).ignoresSafeArea()
                    .overlay(Text("PaperSage").font(.title.bold()).foregroundStyle(Color.sage))
            }
        }
        .onAppear { if current == nil { refresh() } }
        .sheet(isPresented: $picking, onDismiss: { importFocus = true }) {
            FilePicker { url in
                picking = false
                if let url { importFile(url) }
            }
        }
    }

    private var resumeItem: Recent? {
        if lastID.isEmpty { return recent.first }
        return recent.first { $0.id.uuidString == lastID && String($0.revision) == lastRevision }
    }

    private var library: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Label("PaperSage", systemImage: "book.closed.fill")
                    .font(.headline).foregroundStyle(Color.sage)
                Text("我的稿件").font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
                if let first = resumeItem {
                    Button { open(first) } label: {
                        VStack(alignment: .leading, spacing: 10) {
                            Label("继续写", systemImage: "pencil.line").font(.subheadline)
                            Text(verbatim: first.title).font(.title2.bold()).lineLimit(3)
                                .truncationMode(.middle)
                            details(first)
                        }
                        .padding(20).frame(maxWidth: .infinity, alignment: .leading)
                        .background { Landscape() }
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    }
                    .buttonStyle(.plain)
                } else if recent.isEmpty && busy == nil && failure == nil {
                    VStack(spacing: 16) {
                        Image(systemName: "doc.richtext")
                            .font(.system(size: 48, weight: .light)).foregroundStyle(Color.sage)
                            .frame(width: 114, height: 118)
                            .background { Landscape() }
                            .clipShape(RoundedRectangle(cornerRadius: 18))
                            .accessibilityHidden(true)
                        Text("写下第一笔").font(.title2.bold())
                    }
                    .padding(.top, 16).frame(maxWidth: .infinity)
                }
                VStack(spacing: 10) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { entryButtons }
                        VStack(spacing: 8) { entryButtons }
                    }
                    Text("只保存在本机。导入会创建副本，原文件不变。")
                        .font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let busy {
                    ProgressView(busy).frame(maxWidth: .infinity)
                }
                if let failure {
                    VStack(alignment: .leading, spacing: 6) {
                        Label(failure, systemImage: "exclamationmark.triangle")
                        if let failedItem, failedItem.revision > 1 {
                            Button("从上一版另存副本") { open(failedItem, previous: true) }
                                .frame(minHeight: 44)
                        }
                        Button("重新加载稿件") { refresh() }.frame(minHeight: 44)
                    }
                    .padding().frame(maxWidth: .infinity, alignment: .leading)
                    .background(.orange.opacity(0.11), in: RoundedRectangle(cornerRadius: 14))
                }
                if !recent.isEmpty {
                    Text("最近保存").font(.headline).accessibilityAddTraits(.isHeader)
                    LazyVStack(spacing: 0) {
                        ForEach(recent) { item in
                            Button { open(item) } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: "doc.text").foregroundStyle(Color.sage)
                                        .font(.title2).accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 5) {
                                        Text(verbatim: item.title).font(.body.weight(.medium))
                                            .lineLimit(2).truncationMode(.middle)
                                        details(item)
                                    }
                                    Spacer(minLength: 0)
                                    Image(systemName: "chevron.right").foregroundStyle(.secondary)
                                        .accessibilityHidden(true)
                                }
                                .frame(minHeight: 52).padding(.vertical, 10).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                            Divider()
                        }
                    }
                }
            }
            .padding(20).frame(maxWidth: 640)
            .disabled(busy != nil)
        }
    }

    private var entryButtons: some View {
        Group {
            Button {
                current = WritingSession(draft: Draft(), store: store)
            } label: {
                Label("空白起笔", systemImage: "square.and.pencil")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.borderedProminent)
            .tint(Color(red: 0.29, green: 0.30, blue: 0.78))
            Button { picking = true } label: {
                Label("导入副本", systemImage: "doc.badge.plus")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(.bordered)
            .accessibilityFocused($importFocus)
        }
    }

    private func details(_ item: Recent) -> some View {
        let kind = item.name.isEmpty ? "本机稿" : "本机副本"
        return Text("\(kind) · 第 \(item.number) 份 · \(item.date.formatted(date: .abbreviated, time: .shortened))")
            .font(.footnote).foregroundStyle(.secondary)
    }

    private func begin(_ label: String) {
        busy = label
        failure = nil
        failedItem = nil
    }

    private func report(_ message: String) {
        failure = message
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    private func refresh() {
        guard busy == nil else { return }
        begin("正在读取稿件")
        Task {
            defer { busy = nil }
            do { recent = try await store.recent() }
            catch { report("暂时无法读取本机稿件。请解锁后重试。") }
        }
    }

    private func open(_ item: Recent, previous: Bool = false) {
        guard busy == nil else { return }
        begin("正在打开")
        Task {
            defer { busy = nil }
            do {
                let draft = try await store.load(item, previous: previous)
                current = WritingSession(draft: draft, store: store)
            } catch {
                if !previous { failedItem = item }
                report(previous ? "上一版也无法核对。原记录已保留。" : DraftError.damaged.localizedDescription)
            }
        }
    }

    private func importFile(_ url: URL) {
        guard busy == nil else { return }
        begin("正在读取文件")
        Task {
            defer { busy = nil }
            do {
                let draft = try await ImportReader().read(url)
                current = WritingSession(draft: draft, store: store)
            } catch {
                report(((error as? DraftError) ?? .unavailable).localizedDescription)
            }
        }
    }
}

// The decoration carries no document content.
private struct Landscape: View {
    var body: some View {
        GeometryReader { box in
            let w = box.size.width
            let h = box.size.height
            ZStack(alignment: .bottomTrailing) {
                LinearGradient(colors: [Color.sage.opacity(0.07), Color.sage.opacity(0.16)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
                Circle().fill(.orange.opacity(0.17)).frame(width: min(w, h) * 0.30)
                    .offset(x: -w * 0.08, y: -h * 0.37)
                ForEach(0..<3, id: \.self) { i in
                    Path { p in
                        let y = h * (0.68 + CGFloat(i) * 0.11)
                        p.move(to: CGPoint(x: 0, y: h))
                        p.addLine(to: CGPoint(x: w * 0.57, y: y))
                        p.addLine(to: CGPoint(x: w * 0.69, y: y + h * 0.08))
                        p.addLine(to: CGPoint(x: w, y: y - h * 0.23))
                        p.addLine(to: CGPoint(x: w, y: h))
                        p.closeSubpath()
                    }.fill(Color.sage.opacity(0.07))
                }
            }
        }.accessibilityHidden(true)
    }
}

@MainActor
struct FilePicker: UIViewControllerRepresentable {
    let finish: (URL?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish) }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
        picker.allowsMultipleSelection = false
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker: UIDocumentPickerViewController, context: Context) {}

    static func dismantleUIViewController(_ picker: UIDocumentPickerViewController, coordinator: Coordinator) {
        picker.delegate = nil
        coordinator.invalidate()
    }

    @MainActor
    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private var completion: ((URL?) -> Void)?
        init(_ finish: @escaping (URL?) -> Void) { completion = finish }
        func invalidate() { completion = nil }
        private func finish(_ url: URL?) {
            let action = completion
            completion = nil
            action?(url)
        }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil) }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            finish(urls.first)
        }
    }
}
