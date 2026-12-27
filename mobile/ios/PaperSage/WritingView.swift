import SwiftUI
import UIKit

@MainActor
struct WritingView: View {
    @ObservedObject var session: WritingSession
    let remember: (UUID, Int64) -> Void
    let close: () -> Void
    @StateObject private var controls = EditorControls()
    @Environment(\.scenePhase) private var phase
    @State private var leaving = false
    @State private var showFailure = false
    @State private var discard = false
    @State private var choosePosition = false
    @State private var finishComposition = false

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            DraftEditor(session: session, controls: controls)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .leading) {
                    Color.clear.frame(width: 14).contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 24).onEnded { value in
                            if value.translation.width > 55 &&
                                abs(value.translation.height) < value.translation.width {
                                leave()
                            }
                        }).accessibilityHidden(true)
                }
        }
        .onAppear {
            choosePosition = session.draft.selection == nil
            Task { await session.flush() }
        }
        .onChange(of: session.draft.base, initial: true) { _, version in
            if version != .new { remember(session.draft.id, version.value) }
        }
        .onChange(of: phase) { _, value in
            if value != .active {
                controls.view?.capture()
                BackgroundSave.start(session)
            }
        }
        .onChange(of: session.state) { _, value in
            if case .failed(let reason) = value {
                UIAccessibility.post(notification: .announcement,
                                     argument: "保存失败。" + reason.localizedDescription)
            }
        }
        .accessibilityAction(.escape) { leave() }
        .alert("保存失败", isPresented: $showFailure) {
            Button("重试") { save() }
            Button("另存副本") { Task { await session.saveSeparateCopy() } }
            Button("放弃修改并返回", role: .destructive) { discard = true }
            Button("继续编辑", role: .cancel) {}
        } message: {
            if case .failed(let reason) = session.state { Text(reason.localizedDescription) }
        }
        .confirmationDialog("放弃未保存的文字？", isPresented: $discard, titleVisibility: .visible) {
            Button("放弃未保存的文字", role: .destructive) {
                if case .failed = session.state, !session.composing { close() }
            }
            Button("继续编辑", role: .cancel) {}
        } message: {
            Text("未写入的修改无法找回。已写入本机的版本会保留。")
        }
        .alert("请先完成选词", isPresented: $finishComposition) {
            Button("继续输入", role: .cancel) {}
        }
        .alert("请点选继续写的位置", isPresented: $choosePosition) {
            Button("好", role: .cancel) {}
        } message: { Text("上次的光标位置无法核对，已打开原文。") }
    }

    private var header: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button(action: leave) { icon("chevron.backward") }
                    .accessibilityLabel("返回稿件").keyboardShortcut(.escape, modifiers: [])
                Text(verbatim: session.draft.title)
                    .font(.headline).lineLimit(1).truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Button { controls.view?.undoEdit() } label: { icon("arrow.uturn.backward") }
                    .accessibilityLabel("撤销").disabled(!controls.canUndo || session.composing)
                if controls.typing {
                    Button { controls.view?.resignFirstResponder() } label: { icon("keyboard.chevron.compact.down") }
                        .accessibilityLabel("收起键盘").disabled(session.composing)
                }
                Button(action: save) {
                    Text("保存").fontWeight(.semibold).frame(minWidth: 48, minHeight: 44)
                }
                .disabled(session.composing || session.state == .writing)
                .keyboardShortcut("s", modifiers: .command)
            }
            .padding(.horizontal, 6)
            HStack(spacing: 6) {
                Text(session.draft.name.isEmpty ? "本机稿" : "本机副本")
                if let number = session.draft.number { Text("第 \(number) 份") }
                Text("·").accessibilityHidden(true)
                if case .failed = session.state {
                    Button { showFailure = true } label: {
                        Label("保存失败 · 处理", systemImage: "exclamationmark.triangle")
                            .frame(minHeight: 44)
                    }.disabled(session.composing)
                } else {
                    Text(session.message)
                        .accessibilityLabel(Text(session.message))
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 18).padding(.bottom, 8)
            .font(.subheadline).foregroundStyle(.secondary)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .disabled(leaving)
    }

    private func icon(_ symbol: String) -> some View {
        Image(systemName: symbol).frame(width: 44, height: 44).contentShape(Rectangle())
    }

    private func save() {
        controls.view?.capture()
        guard !session.composing else { return }
        Task { await session.flush(explicit: true, includeSelection: true) }
    }

    private func leave() {
        guard !leaving else { return }
        controls.view?.capture()
        guard !session.composing else { finishComposition = true; return }
        if case .failed = session.state { showFailure = true; return }
        leaving = true
        controls.view?.resignFirstResponder()
        controls.view?.isUserInteractionEnabled = false
        controls.view?.capture()
        Task {
            if await session.flush(includeSelection: true) {
                close()
            } else {
                controls.view?.isUserInteractionEnabled = true
                leaving = false
                if case .failed = session.state { showFailure = true }
            }
        }
    }
}

@MainActor
private final class BackgroundSave {
    private var identifier = UIBackgroundTaskIdentifier.invalid

    static func start(_ session: WritingSession) {
        let job = BackgroundSave()
        job.identifier = UIApplication.shared.beginBackgroundTask(withName: "Save draft") {
            Task { @MainActor in job.end() }
        }
        Task {
            defer { job.end() }
            await session.flush(includeSelection: true)
        }
    }

    private func end() {
        guard identifier != .invalid else { return }
        UIApplication.shared.endBackgroundTask(identifier)
        identifier = .invalid
    }
}
