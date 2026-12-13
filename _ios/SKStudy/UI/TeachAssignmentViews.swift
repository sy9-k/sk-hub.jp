import SwiftUI

// MARK: - 課題をつくる

/// 単語帳・単語の小テストを、クラスに配る
struct NewAssignmentView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss

    let cid: String
    let className: String
    let onCreated: () -> Void

    @State private var kind: AssignmentKind = .wordtest
    @State private var setID = ""
    @State private var title = ""
    @State private var count = 10
    @State private var format: QuizFormat = .auto
    @State private var hasDue = false
    @State private var due = Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date()
    @State private var published = true
    @State private var noCopy = false
    @State private var busy = false
    @State private var errorText: String?

    private var selectedSet: WordSet? {
        store.allSets.first { $0.id == setID }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("種類", selection: $kind) {
                        Text("単語の小テスト").tag(AssignmentKind.wordtest)
                        Text("単語帳").tag(AssignmentKind.words)
                    }
                    .pickerStyle(.segmented)
                } footer: {
                    Text(kind == .wordtest
                         ? "決まった数を 1 回だけ解きます。答えと点数が届きます。"
                         : "生徒が自分のペースで学習します。覚えた語の数が届きます。")
                }

                Section("単語帳") {
                    Picker("配る単語帳", selection: $setID) {
                        if !store.skSets.isEmpty {
                            Section("SK 認定コンテンツ") {
                                ForEach(store.skSets) { Text("\($0.title)（\($0.words.count) 語）").tag($0.id) }
                            }
                        }
                        if !store.mySets.isEmpty {
                            Section("マイ単語帳") {
                                ForEach(store.mySets) { Text("\($0.title)（\($0.words.count) 語）").tag($0.id) }
                            }
                        }
                    }
                    if kind == .wordtest, let s = selectedSet {
                        Stepper("問題の数 \(min(count, s.words.count)) 問", value: $count, in: 1...max(1, min(100, s.words.count)))
                        Picker("形式", selection: $format) {
                            ForEach(QuizFormat.allCases) { Text($0.label).tag($0) }
                        }
                    }
                }

                Section {
                    TextField("空なら、単語帳の名前", text: $title)
                } header: {
                    Text("課題の名前")
                }

                Section {
                    Toggle("締め切りを決める", isOn: $hasDue.animation())
                    if hasDue {
                        DatePicker("締め切り", selection: $due, displayedComponents: [.date, .hourAndMinute])
                    }
                }

                Section {
                    Toggle("すぐ生徒に公開する", isOn: $published)
                    if kind == .words || kind == .wordtest {
                        Toggle("生徒がコピーできないようにする", isOn: $noCopy)
                    }
                } footer: {
                    Text("公開は、あとで切りかえられます。「\(className)」の生徒に配ります。")
                }

                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
            }
            .navigationTitle("配信する")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("やめる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("配信") { Task { await send() } }
                        .disabled(busy || selectedSet == nil)
                }
            }
            .onAppear {
                if setID.isEmpty { setID = store.skSets.first?.id ?? store.mySets.first?.id ?? "" }
            }
        }
    }

    private func send() async {
        guard let set = selectedSet else { return }
        busy = true
        errorText = nil
        defer { busy = false }
        var draft = AssignmentDraft(set: set)
        draft.kind = kind
        draft.title = title
        draft.count = count
        draft.format = format
        draft.due = hasDue ? due : nil
        draft.published = published
        draft.noCopy = noCopy
        do {
            try await teacher.createAssignment(cid, draft)
            onCreated()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

// MARK: - 提出と採点

/// 1 つの課題の、公開の設定と提出の一覧
struct TeachResultsView: View {
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss

    let cls: TeachClass
    @State var assignment: Assignment
    let roster: [RosterEntry]

    @State private var subs: [TeachSubmission] = []
    @State private var loading = true
    @State private var errorText: String?
    @State private var confirmDelete = false
    @State private var confirmReturn = false
    @State private var gradingAll = false

    private struct Row: Identifiable {
        let id: String
        let name: String
        let member: Bool
        let sub: TeachSubmission?
    }

    private var rows: [Row] {
        var out = roster.map { r in Row(id: r.slotId, name: r.name, member: true, sub: subs.first { $0.id == r.slotId }) }
        let known = Set(roster.map(\.slotId))
        out += subs.filter { !known.contains($0.id) }.map { Row(id: $0.id, name: $0.name, member: false, sub: $0) }
        return out
    }

    var body: some View {
        List {
            if let errorText {
                Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
            }

            Section("公開") {
                Toggle("生徒に公開する", isOn: Binding(
                    get: { assignment.published },
                    set: { v in Task { await setFlag(published: v) } }
                ))
                if assignment.kind == .wordtest {
                    LabeledContent("結果") {
                        Text(assignment.resultsOpen ? "返却ずみ" : "未返却").foregroundStyle(.secondary)
                    }
                    if assignment.resultsOpen {
                        Button("返却を取り消す") { Task { await setFlag(resultsOpen: false) } }
                    } else {
                        Button("返却する") { confirmReturn = true }
                    }
                }
            }

            if assignment.kind == .wordtest {
                Section {
                    Button { Task { await gradeAll() } } label: {
                        if gradingAll { ProgressView() } else { Label("まとめて採点して保存", systemImage: "checkmark.circle") }
                    }
                    .disabled(subs.isEmpty || gradingAll)
                } footer: {
                    Text("小テストは、生徒の端末で採点ずみです。保存すると、返却したときに生徒に届きます。")
                }
            }

            Section("提出（\(rows.filter { $0.sub != nil }.count) / \(rows.count)）") {
                if loading && subs.isEmpty {
                    HStack(spacing: 12) { ProgressView(); Text("読み込み中…") }
                } else if rows.isEmpty {
                    Text("まだ生徒がいません。").foregroundStyle(.secondary)
                }
                ForEach(rows) { row in
                    if let sub = row.sub {
                        NavigationLink {
                            SubmissionDetailView(cls: cls, assignment: assignment, sub: sub) { Task { await load() } }
                        } label: { submissionRow(row, sub) }
                    } else {
                        HStack {
                            Text(row.name)
                            Spacer()
                            Text("未提出").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }

            Section {
                ShareLink(item: csv, subject: Text(assignment.title)) {
                    Label("CSV で共有", systemImage: "square.and.arrow.up")
                }
                Button("この配信を削除", role: .destructive) { confirmDelete = true }
            }
        }
        .navigationTitle(assignment.title)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .confirmationDialog("返却しますか？", isPresented: $confirmReturn, titleVisibility: .visible) {
            Button("返却する") { Task { await setFlag(resultsOpen: true) } }
            Button("やめる", role: .cancel) {}
        } message: { Text("提出した生徒に、点数と答えが見えるようになります。まだ提出していない生徒がいても、返却できます。") }
        .confirmationDialog("この配信を削除しますか？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("削除する", role: .destructive) { Task { await delete() } }
            Button("やめる", role: .cancel) {}
        } message: { Text("生徒の提出と採点もすべて消えます。もとに戻せません。") }
    }

    private func submissionRow(_ row: Row, _ sub: TeachSubmission) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(row.name)
                if let at = sub.submittedAt {
                    Text(at.formatted(.dateTime.month().day().hour().minute())).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(assignment.kind == .words ? "覚えた \(sub.score.ok) / \(sub.score.total)" : "\(sub.score.ok) / \(sub.score.total)")
                    .monospacedDigit()
                if let g = sub.grade {
                    Label("採点ずみ", systemImage: "checkmark.circle.fill").font(.caption).foregroundStyle(.green)
                        .labelStyle(.titleAndIcon)
                    if !g.note.isEmpty { Image(systemName: "text.bubble").font(.caption).foregroundStyle(.secondary) }
                }
            }
        }
    }

    private var csv: String {
        func q(_ s: String) -> String { "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" }
        let head: [String] = ["名前", "状態", "提出", "生徒の点", "先生の採点"]
        var lines: [String] = [head.map(q).joined(separator: ",")]
        for r in rows {
            let s = r.sub
            var submittedAt = ""
            var own = ""
            var graded = ""
            if let s {
                submittedAt = s.submittedAt?.formatted(.iso8601) ?? ""
                own = "\(s.score.ok)/\(s.score.total)"
            }
            if let g = s?.grade { graded = "\(g.ok)/\(g.total)" }
            let status: String = (s == nil) ? "未提出" : "提出"
            let cols: [String] = [r.name, status, submittedAt, own, graded]
            lines.append(cols.map(q).joined(separator: ","))
        }
        return lines.joined(separator: "\r\n")
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            subs = try await teacher.submissions(cls.id, assignment.id)
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func setFlag(published: Bool? = nil, resultsOpen: Bool? = nil) async {
        do {
            try await teacher.setFlag(cls.id, assignment.id, published: published, resultsOpen: resultsOpen)
            if let published { assignment.published = published }
            if let resultsOpen { assignment.resultsOpen = resultsOpen }
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func gradeAll() async {
        gradingAll = true
        defer { gradingAll = false }
        do {
            for s in subs {
                try await teacher.saveGrade(cls.id, assignment.id, slot: s.id, ok: s.score.ok, total: s.score.total, note: s.grade?.note ?? "")
            }
            await load()
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func delete() async {
        do {
            try await teacher.deleteAssignment(cls.id, assignment.id)
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

/// 1 人分の提出。答えを見て、ひとことを添えて採点を保存する
struct SubmissionDetailView: View {
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss

    let cls: TeachClass
    let assignment: Assignment
    let sub: TeachSubmission
    let onChanged: () -> Void

    @State private var note = ""
    @State private var busy = false
    @State private var confirmReset = false
    @State private var errorText: String?

    var body: some View {
        List {
            Section {
                LabeledContent("名前") { Text(sub.name).foregroundStyle(.secondary) }
                if let at = sub.submittedAt {
                    LabeledContent("提出") { Text(at.formatted(.dateTime.month().day().hour().minute())).foregroundStyle(.secondary) }
                }
            }

            switch assignment.kind {
            case .wordtest:
                Section("結果") {
                    VStack(spacing: 4) {
                        Text("\(sub.score.pct) 点").font(.largeTitle.bold())
                        Text("\(sub.score.ok) / \(sub.score.total)").foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                }
                Section("答え") {
                    ForEach(Array(sub.asSubmission.testItems.enumerated()), id: \.offset) { _, it in
                        HStack(alignment: .top, spacing: 10) {
                            Text(it.ok ? "○" : "×")
                                .font(.headline)
                                .foregroundStyle(it.ok ? Color.green : Color.red)
                                .frame(width: 22)
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(it.prompt.isEmpty ? it.w : it.prompt)
                                    Text(it.type == "write" ? "書き取り" : "4 択").font(.caption2).foregroundStyle(.secondary)
                                }
                                if !it.ok {
                                    Text("答え: \(it.given.isEmpty ? "（答えなし）" : it.given)").font(.caption).foregroundStyle(.secondary)
                                }
                                Text("正解: \(it.correct)").font(.caption.bold())
                            }
                        }
                    }
                }
                Section {
                    TextField("生徒へのひとこと（返却すると見えます）", text: $note, axis: .vertical)
                        .lineLimit(2...6)
                    Button { Task { await save() } } label: {
                        if busy { ProgressView() } else { Text("採点を保存") }
                    }
                    .disabled(busy)
                }
            case .words:
                let p = sub.progress
                Section("学習の進み具合") {
                    LabeledContent("記憶度") { Text("\(p["memory"] ?? 0)%") }
                    LabeledContent("覚えた") { Text("\(p["mastered"] ?? 0) / \(p["total"] ?? 0)") }
                    LabeledContent("記憶中") { Text("\(p["learning"] ?? 0)") }
                    LabeledContent("弱点") { Text("\(p["weak"] ?? 0)") }
                    LabeledContent("未学習") { Text("\(p["new"] ?? 0)") }
                    if let at = sub.updatedAt {
                        LabeledContent("最後に送られた日時") { Text(at.formatted(.dateTime.month().day().hour().minute())) }
                    }
                }
            case .print:
                Section {
                    Text("プリント・試験の答えの確認と採点は、Web 版で行ってください。")
                }
            }

            Section {
                Button("提出をやり直させる", role: .destructive) { confirmReset = true }
            } footer: {
                Text("この生徒の提出と採点を消します。もう一度解けるようになります。")
            }

            if let errorText {
                Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
            }
        }
        .navigationTitle("\(sub.name) さんの提出")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { note = sub.grade?.note ?? "" }
        .confirmationDialog("提出をやり直させますか？", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("やり直させる", role: .destructive) { Task { await reset() } }
            Button("やめる", role: .cancel) {}
        } message: { Text("\(sub.name) さんの提出と採点を消します。") }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await teacher.saveGrade(cls.id, assignment.id, slot: sub.id, ok: sub.score.ok, total: sub.score.total, note: note)
            onChanged()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func reset() async {
        do {
            try await teacher.resetSubmission(cls.id, assignment.id, slot: sub.id)
            onChanged()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}
