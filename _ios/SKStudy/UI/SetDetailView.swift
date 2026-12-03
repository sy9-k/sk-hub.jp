import SwiftUI

struct SetDetailView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var speaker: Speaker
    let setID: String

    @State private var editing: WordSet?
    @State private var copied = false

    var body: some View {
        if let set = store.set(setID) {
            content(set)
        } else {
            ContentUnavailableView("単語帳が見つかりません", systemImage: "questionmark.folder", description: Text("消されたか、ほかの端末で作ったマイ単語帳かもしれません。"))
        }
    }

    @ViewBuilder
    private func content(_ set: WordSet) -> some View {
        let stats = store.stats(of: set)
        List {
            Section {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 14) {
                        LangBadge(set: set, size: 52)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(set.title).font(.title3.bold())
                            Text("\(set.langDisplayName) ・ \(stats.total) 語").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    if let d = set.description, !d.isEmpty {
                        Text(d).font(.subheadline).foregroundStyle(.secondary)
                    }
                    HStack(spacing: 16) {
                        ZStack {
                            RingView(value: Double(stats.memory) / 100, lineWidth: 9)
                            Text("\(stats.memory)%").font(.headline.monospacedDigit())
                        }
                        .frame(width: 72, height: 72)
                        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                            GridRow { dot(.mastered); Text("記憶済み"); Text("\(stats.mastered)").monospacedDigit() }
                            GridRow { dot(.learning); Text("記憶中"); Text("\(stats.learning)").monospacedDigit() }
                            GridRow { dot(.weak); Text("弱点"); Text("\(stats.weak)").monospacedDigit() }
                            GridRow { dot(.new); Text("未学習"); Text("\(stats.new)").monospacedDigit() }
                        }
                        .font(.caption)
                    }
                    if let last = store.tests(of: set.id).last {
                        Label("前回の小テスト \(last.ok) / \(last.total)", systemImage: "checkmark.circle")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 4)
            }

            Section {
                VStack(spacing: 10) {
                    Button { start(set, .learn) } label: {
                        Label("学習をはじめる", systemImage: "play.fill").frame(maxWidth: .infinity)
                    }
                    .skProminentButton()
                    .controlSize(.large)
                    HStack(spacing: 10) {
                        Button { start(set, .card) } label: {
                            Label("カード", systemImage: "rectangle.on.rectangle").frame(maxWidth: .infinity)
                        }
                        .skSecondaryButton()
                        Button { start(set, .test) } label: {
                            Label("小テスト", systemImage: "checkmark.circle").frame(maxWidth: .infinity)
                        }
                        .skSecondaryButton()
                    }
                    .controlSize(.large)
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .disabled(set.words.isEmpty)
            }

            Section("単語（\(set.words.count)）") {
                ForEach(set.words) { word in
                    HStack(alignment: .top, spacing: 10) {
                        Circle().fill(store.status(of: word, in: set).color).frame(width: 10, height: 10).padding(.top, 7)
                            .accessibilityLabel(store.status(of: word, in: set).label)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(word.w).font(.headline)
                            if let r = word.r, !r.isEmpty { Text(r).font(.caption).foregroundStyle(.secondary) }
                            Text(word.m).font(.subheadline)
                            if let ex = word.ex, !ex.isEmpty {
                                Text(ex).font(.footnote).foregroundStyle(.secondary).padding(.top, 2)
                            }
                        }
                        Spacer(minLength: 0)
                        if !set.speechCode.isEmpty {
                            Button {
                                speaker.speak(word.w, lang: set.speechCode, rate: store.prefs.speechRate)
                            } label: {
                                Image(systemName: "speaker.wave.2.fill")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("\(word.w) を読み上げる")
                        }
                    }
                }
            }
        }
        .navigationTitle(set.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if set.isMine {
                    Button("編集") { editing = set }
                } else {
                    Button {
                        store.copyToMine(set)
                        copied = true
                    } label: {
                        Label("マイ単語帳にコピー", systemImage: "square.and.arrow.down")
                    }
                }
            }
        }
        .sheet(item: $editing) { SetEditorView(existing: $0) }
        .alert("マイ単語帳にコピーしました", isPresented: $copied) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("「マイ単語帳」のタブで、自由に編集できます。")
        }
    }

    private func dot(_ s: WordStatus) -> some View {
        Circle().fill(s.color).frame(width: 8, height: 8)
    }

    private func start(_ set: WordSet, _ mode: SessionMode) {
        store.activeSession = SessionConfig(setID: set.id, mode: mode)
    }
}
