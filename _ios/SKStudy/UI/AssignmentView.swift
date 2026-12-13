import SwiftUI

/// 1 つの課題（単語帳・小テスト・プリント）
struct AssignmentView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var classes: ClassService

    let cid: String
    let assignment: Assignment
    let onChanged: () -> Void

    @State private var submission: Submission?
    @State private var grade: TeacherGrade?
    @State private var loading = true
    @State private var errorText: String?
    /// 学習を始めた（閉じたあとに、進み具合を送る・提出を読みなおす）
    @State private var started = false

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Label(assignment.kindName, systemImage: assignment.kindIcon)
                        .font(.subheadline).foregroundStyle(Color.skBlue)
                    Text(assignment.title).font(.title3.bold())
                    if let due = assignment.due {
                        Label("締め切り \(due.formatted(.dateTime.month().day().weekday().hour().minute()))", systemImage: "calendar")
                            .font(.footnote)
                            .foregroundStyle(due < Date() && submission == nil ? Color.red : Color.secondary)
                    }
                }
                .padding(.vertical, 4)
            }

            switch assignment.kind {
            case .words: wordsSection
            case .wordtest: testSection
            case .print: printSection
            }

            if let errorText {
                Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
            }
        }
        .navigationTitle("課題")
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .onChange(of: store.activeSession?.id) { _, id in
            // 学習の画面が閉じたとき
            guard id == nil, started else { return }
            started = false
            Task {
                if assignment.kind == .words { await reportProgress() }
                await reload()
                onChanged()
            }
        }
    }

    // MARK: 単語帳

    @ViewBuilder
    private var wordsSection: some View {
        Section {
            if let set = assignment.set {
                LabeledContent("単語数") { Text("\(set.words.count) 語").foregroundStyle(.secondary) }
                if let s = submission {
                    LabeledContent("先生に送った記録") { Text("覚えた \(s.score.ok) / \(s.score.total) 語").foregroundStyle(.secondary) }
                }
                Button { start(.learn) } label: { Label("学習する", systemImage: "play.fill") }
                    .disabled(set.words.isEmpty)
                Button { start(.card) } label: { Label("単語カード", systemImage: "rectangle.stack") }
                    .disabled(set.words.isEmpty)
            } else {
                Text("単語が入っていません。").foregroundStyle(.secondary)
            }
        } footer: {
            Text("学習すると、覚えぐあいが先生に送られます。")
        }
    }

    private func start(_ mode: SessionMode) {
        guard let set = assignment.set else { return }
        store.cacheClassSet(set)
        started = true
        store.activeSession = SessionConfig(setID: set.id, mode: mode)
    }

    private func reportProgress() async {
        guard let set = assignment.set else { return }
        let s = store.stats(of: set)
        let data: [String: Any] = [
            "kind": "words",
            "progress": ["total": s.total, "mastered": s.mastered, "learning": s.learning, "weak": s.weak, "new": s.new, "memory": s.memory]
        ]
        do {
            try await classes.submit(cid, assignment.id, ok: s.mastered, total: s.total, data: data, update: submission != nil)
        } catch {
            // 送れなくても、次の学習のときにまた送る
        }
    }

    // MARK: 小テスト

    @ViewBuilder
    private var testSection: some View {
        if let sub = submission {
            if !assignment.resultsOpen {
                Section {
                    Label("提出ずみ", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    Text("結果は、先生が返却すると見られます。").font(.footnote).foregroundStyle(.secondary)
                }
            } else {
                Section("結果") {
                    VStack(spacing: 4) {
                        Text("\(sub.score.pct) 点").font(.largeTitle.bold())
                        Text("\(sub.score.ok) / \(sub.score.total)").foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    if let g = grade {
                        Label("先生の採点: \(g.ok) / \(g.total)（\(g.pct)%）", systemImage: "graduationcap")
                        if !g.note.isEmpty { Text(g.note).font(.footnote).foregroundStyle(.secondary) }
                    }
                }
                Section("答え") {
                    ForEach(Array(sub.testItems.enumerated()), id: \.offset) { _, it in
                        HStack(alignment: .top, spacing: 10) {
                            Text(it.ok ? "○" : "×")
                                .font(.headline)
                                .foregroundStyle(it.ok ? Color.green : Color.red)
                                .frame(width: 22)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(it.prompt.isEmpty ? it.w : it.prompt)
                                if !it.ok {
                                    Text("あなた: \(it.given.isEmpty ? "（答えなし）" : it.given)")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Text("正解: \(it.correct)").font(.caption.bold())
                            }
                        }
                    }
                }
            }
        } else {
            Section {
                let count = min(assignment.testCount, assignment.set?.words.count ?? 0)
                Label("\(count) 問", systemImage: "questionmark.circle")
                Label("提出は 1 回だけ。提出する前に、全部の答えを確かめられます", systemImage: "paperplane")
                Label("結果は、先生が返却すると見られます", systemImage: "tray.and.arrow.down")
                Button { startTest() } label: { Label("はじめる", systemImage: "play.fill") }
                    .disabled((assignment.set?.words.isEmpty ?? true) || loading)
            }
        }
    }

    private func startTest() {
        guard let set = assignment.set, !set.words.isEmpty else { return }
        store.cacheClassSet(set)
        let classID = cid
        let assignmentID = assignment.id
        let service = classes
        let options = ClassTestOptions(count: assignment.testCount, format: assignment.testFormat) { results in
            do {
                let ok = results.filter { $0.ok }.count
                let data: [String: Any] = ["kind": "wordtest", "items": results.map { $0.json }]
                try await service.submit(classID, assignmentID, ok: ok, total: results.count, data: data, update: false)
                return true
            } catch {
                return false
            }
        }
        started = true
        store.activeSession = SessionConfig(setID: set.id, mode: .test, classTest: options)
    }

    // MARK: プリント・試験

    @ViewBuilder
    private var printSection: some View {
        Section {
            Text(assignment.isExam
                 ? "この試験は、Web 版で受けます。"
                 : "このプリントは、Web 版で開いて、答えを書きます。")
            if let url = URL(string: "https://sk-hub.jp/study/#/task/\(cid)/\(assignment.id)") {
                Link(destination: url) { Label("Web 版で開く", systemImage: "safari") }
            }
            if submission != nil {
                Label("提出ずみ", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            }
        } footer: {
            Text("プリント・試験のアプリでの表示は、これから対応します。")
        }
    }

    // MARK: 読み込み

    private func reload() async {
        loading = true
        defer { loading = false }
        do {
            submission = try await classes.mySubmission(cid, assignment.id)
            grade = submission != nil ? await classes.myGrade(cid, assignment.id) : nil
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}
