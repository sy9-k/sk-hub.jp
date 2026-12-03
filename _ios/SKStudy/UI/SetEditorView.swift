import SwiftUI

/// マイ単語帳の作成・編集
struct SetEditorView: View {
    @EnvironmentObject var store: StudyStore
    @Environment(\.dismiss) private var dismiss

    struct Draft: Identifiable {
        let id = UUID()
        var w = ""
        var m = ""
        var r = ""
        var ex = ""
        var exm = ""
    }

    private let existing: WordSet?
    @State private var title: String
    @State private var lang: String
    @State private var langName: String
    @State private var speech: String
    @State private var desc: String
    @State private var words: [Draft]
    @State private var bulk = ""

    private static let speechChoices: [(String, String)] = [
        ("", "読み上げない"), ("ja-JP", "日本語"), ("en-US", "英語"), ("ko-KR", "韓国語"), ("zh-CN", "中国語"),
        ("fr-FR", "フランス語"), ("de-DE", "ドイツ語"), ("es-ES", "スペイン語"), ("it-IT", "イタリア語"), ("ru-RU", "ロシア語")
    ]

    init(existing: WordSet?) {
        self.existing = existing
        _title = State(initialValue: existing?.title ?? "")
        _lang = State(initialValue: existing?.lang ?? "en")
        _langName = State(initialValue: existing?.langName ?? "")
        _speech = State(initialValue: existing?.speech ?? "")
        _desc = State(initialValue: existing?.description ?? "")
        _words = State(initialValue: (existing?.words ?? []).map {
            Draft(w: $0.w, m: $0.m, r: $0.r ?? "", ex: $0.ex ?? "", exm: $0.exm ?? "")
        })
    }

    private var canSave: Bool {
        !title.trimmingCharacters(in: .whitespaces).isEmpty
            && words.contains { !$0.w.trimmingCharacters(in: .whitespaces).isEmpty && !$0.m.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("単語帳") {
                    TextField("タイトル", text: $title)
                    Picker("言語", selection: $lang) {
                        Text("英語").tag("en")
                        Text("韓国語").tag("ko")
                        Text("中国語").tag("zh")
                        Text("その他").tag("custom")
                    }
                    if lang == "custom" {
                        TextField("言語の名前（例: フランス語）", text: $langName)
                        Picker("読み上げ", selection: $speech) {
                            ForEach(Self.speechChoices, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                    TextField("説明（任意）", text: $desc, axis: .vertical)
                }

                Section("まとめて追加") {
                    TextEditor(text: $bulk)
                        .frame(minHeight: 90)
                        .font(.body.monospaced())
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    Text("1 行に 1 語。「単語,意味」の形で書きます（タブやコロンでもOK）。")
                        .font(.caption).foregroundStyle(.secondary)
                    Button("追加する") { addBulk() }
                        .disabled(bulk.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }

                Section("単語（\(words.count)）") {
                    ForEach($words) { $d in
                        VStack(alignment: .leading, spacing: 6) {
                            TextField("単語", text: $d.w).font(.headline)
                                .autocorrectionDisabled().textInputAutocapitalization(.never)
                            TextField("意味", text: $d.m)
                            TextField("読み・発音（任意）", text: $d.r).font(.subheadline)
                                .autocorrectionDisabled().textInputAutocapitalization(.never)
                            TextField("例文（任意）", text: $d.ex).font(.subheadline)
                            TextField("例文の意味（任意）", text: $d.exm).font(.subheadline)
                        }
                        .padding(.vertical, 2)
                    }
                    .onDelete { words.remove(atOffsets: $0) }
                    Button { words.append(Draft()) } label: { Label("単語を追加", systemImage: "plus.circle.fill") }
                }
            }
            .navigationTitle(existing == nil ? "単語帳を作る" : "単語帳を編集")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("保存") { save() }.disabled(!canSave) }
            }
        }
    }

    private func addBulk() {
        for line in bulk.split(whereSeparator: \.isNewline) {
            let text = String(line)
            guard let sep = text.firstIndex(where: { $0 == "," || $0 == "，" || $0 == "\t" || $0 == ":" || $0 == "：" }) else { continue }
            let w = text[..<sep].trimmingCharacters(in: .whitespaces)
            let m = text[text.index(after: sep)...].trimmingCharacters(in: .whitespaces)
            if !w.isEmpty, !m.isEmpty { words.append(Draft(w: w, m: m)) }
        }
        bulk = ""
    }

    private func save() {
        var set = existing ?? WordSet(id: StudyStore.newID(), title: "", lang: "en", words: [], source: "mine")
        set.title = title
        set.lang = lang
        set.langName = lang == "custom" ? String(langName.prefix(20)) : nil
        set.speech = lang == "custom" && !speech.isEmpty ? speech : nil
        set.description = desc.isEmpty ? nil : String(desc.prefix(200))
        set.words = words.map { Word(w: $0.w, m: $0.m, r: $0.r, ex: $0.ex, exm: $0.exm) }
        store.upsert(set)
        dismiss()
    }
}
