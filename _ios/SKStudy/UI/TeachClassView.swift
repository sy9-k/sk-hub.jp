import SwiftUI

/// 先生が見る 1 つのクラス: お知らせ・課題・生徒
struct TeachClassView: View {
    @EnvironmentObject var teacher: TeacherService
    @State var cls: TeachClass

    @State private var notices: [ClassNotice] = []
    @State private var assignments: [TeachAssignment] = []
    @State private var roster: [RosterEntry] = []
    @State private var loading = true
    @State private var errorText: String?

    @State private var editingNotice: ClassNotice?
    @State private var creatingNotice = false
    @State private var deletingNotice: ClassNotice?
    @State private var deletingAssignment: TeachAssignment?
    @State private var picking = false
    @State private var creatingAssignment = false
    @State private var removing: RosterEntry?
    @State private var renaming = false
    @State private var newName = ""

    var body: some View {
        List {
            if let errorText {
                Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
            }

            noticeSection
            assignmentSection
            rosterSection

            Section {
                Button { newName = cls.name; renaming = true } label: { Label("クラスの名前を変える", systemImage: "pencil") }
            }
        }
        .navigationTitle(cls.name.isEmpty ? "クラス" : cls.name)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $creatingNotice) {
            NoticeEditor(cid: cls.id, existing: nil) { Task { await load() } }
        }
        .sheet(item: $editingNotice) { n in
            NoticeEditor(cid: cls.id, existing: n) { Task { await load() } }
        }
        .sheet(isPresented: $creatingAssignment) {
            NewAssignmentView(cid: cls.id, className: cls.name) { Task { await load() } }
        }
        .sheet(isPresented: $picking) {
            RosterPicker(cls: cls, current: roster) { Task { await load() } }
        }
        .alert("クラスの名前", isPresented: $renaming) {
            TextField("名前", text: $newName)
            Button("保存") { Task { await rename() } }
            Button("やめる", role: .cancel) {}
        }
        .confirmationDialog("このお知らせを削除しますか？", isPresented: Binding(get: { deletingNotice != nil }, set: { if !$0 { deletingNotice = nil } }), titleVisibility: .visible) {
            Button("削除する", role: .destructive) {
                if let n = deletingNotice { Task { await run { try await teacher.deleteNotice(cls.id, n.id) } } }
                deletingNotice = nil
            }
            Button("やめる", role: .cancel) { deletingNotice = nil }
        } message: { Text("生徒の画面からも消えます。もとに戻せません。") }
        .confirmationDialog("この課題を削除しますか？", isPresented: Binding(get: { deletingAssignment != nil }, set: { if !$0 { deletingAssignment = nil } }), titleVisibility: .visible) {
            Button("削除する", role: .destructive) {
                if let a = deletingAssignment { Task { await run { try await teacher.deleteAssignment(cls.id, a.id) } } }
                deletingAssignment = nil
            }
            Button("やめる", role: .cancel) { deletingAssignment = nil }
        } message: { Text("生徒の提出・採点もすべて消えます。もとに戻せません。") }
        .confirmationDialog("クラスから外しますか？", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible) {
            Button("外す", role: .destructive) {
                if let r = removing { Task { await run { try await teacher.unenroll(cls, personId: r.id) } } }
                removing = nil
            }
            Button("やめる", role: .cancel) { removing = nil }
        } message: { Text("\(removing?.name ?? "") さんを外します。提出した答えは残ります。あとで、また入れられます。") }
    }

    // MARK: お知らせ

    private var noticeSection: some View {
        Section {
            if notices.isEmpty {
                Text("まだお知らせはありません。").foregroundStyle(.secondary)
            }
            ForEach(notices) { n in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        if n.pinned { Image(systemName: "pin.fill").font(.caption).foregroundStyle(.orange) }
                        Text(n.title).font(.headline)
                    }
                    if !n.body.isEmpty { Text(n.body).font(.subheadline).foregroundStyle(.secondary) }
                }
                .swipeActions(edge: .trailing) {
                    Button(role: .destructive) { deletingNotice = n } label: { Label("削除", systemImage: "trash") }
                    Button { editingNotice = n } label: { Label("直す", systemImage: "pencil") }.tint(.skBlue)
                }
            }
        } header: {
            HStack {
                Text("お知らせ（\(notices.count)）")
                Spacer()
                Button { creatingNotice = true } label: { Label("配信する", systemImage: "plus") }
                    .font(.footnote)
            }
        }
    }

    // MARK: 課題

    private var assignmentSection: some View {
        Section {
            if loading && assignments.isEmpty {
                HStack(spacing: 12) { ProgressView(); Text("読み込み中…") }
            } else if assignments.isEmpty {
                Text("まだ配信していません。").foregroundStyle(.secondary)
            }
            ForEach(assignments) { item in
                let a = item.assignment
                NavigationLink {
                    TeachResultsView(cls: cls, assignment: a, roster: roster)
                } label: {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 10) {
                        Image(systemName: a.kindIcon).foregroundStyle(Color.skBlue).frame(width: 26)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(a.title)
                            HStack(spacing: 6) {
                                pill(a.kindName, on: false)
                                pill(a.published ? "公開中" : "非公開", on: a.published)
                                if a.resultsOpen { pill(a.kind == .wordtest ? "返却ずみ" : "結果を公開", on: true) }
                            }
                        }
                    }
                    HStack(spacing: 12) {
                        if let due = a.due {
                            Text("締め切り \(due.formatted(.dateTime.month().day().hour().minute()))")
                        }
                        Text("提出 \(countText(item.submissionCount)) / \(roster.count)")
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
                }
                .swipeActions(edge: .trailing) {
                    Button(role: .destructive) { deletingAssignment = item } label: { Label("削除", systemImage: "trash") }
                }
                .contextMenu {
                    Button {
                        Task { await run { try await teacher.setFlag(cls.id, a.id, published: !a.published) } }
                    } label: { Label(a.published ? "非公開にする" : "公開する", systemImage: a.published ? "eye.slash" : "eye") }
                    if a.kind != .words {
                        Button {
                            Task { await run { try await teacher.setFlag(cls.id, a.id, resultsOpen: !a.resultsOpen) } }
                        } label: { Label(a.resultsOpen ? "返却をとりやめる" : "結果を返却する", systemImage: "tray.and.arrow.down") }
                    }
                }
            }
        } header: {
            HStack {
                Text("配信（\(assignments.count)）")
                Spacer()
                Button { creatingAssignment = true } label: { Label("配信する", systemImage: "plus") }
                    .font(.footnote)
            }
        } footer: {
            Text("タップで、提出の確認と採点ができます。長押しで、公開・非公開と結果の返却を切りかえられます。プリント・試験をつくるのは、Web 版で行ってください。")
        }
    }

    private func countText(_ n: Int?) -> String {
        if let n { return String(n) }
        return "-"
    }

    private func pill(_ text: String, on: Bool) -> some View {
        Text(text)
            .font(.caption2.bold())
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background((on ? Color.green : Color.skBlue).opacity(0.14), in: Capsule())
            .foregroundStyle(on ? Color.green : Color.skBlue)
    }

    // MARK: 生徒

    private var rosterSection: some View {
        Section {
            if roster.isEmpty {
                Text(cls.orgModel ? "まだ生徒がいません。「名簿から入れる」で、学校の名簿から選びます。" : "まだ生徒がいません。")
                    .foregroundStyle(.secondary)
            }
            ForEach(roster) { r in
                HStack {
                    Text(r.name)
                    Spacer()
                    if !r.code.isEmpty {
                        Text(r.code).font(.callout.monospaced()).foregroundStyle(Color.skBlue)
                            .textSelection(.enabled)
                    }
                    Text(r.claimed ? "参加ずみ" : "コード待ち").font(.caption).foregroundStyle(.secondary)
                }
                .swipeActions(edge: .trailing) {
                    if cls.orgModel {
                        Button(role: .destructive) { removing = r } label: { Label("外す", systemImage: "person.badge.minus") }
                    }
                }
            }
        } header: {
            HStack {
                Text("生徒（\(roster.count)）")
                Spacer()
                if cls.orgModel {
                    Button { picking = true } label: { Label("名簿から入れる", systemImage: "person.badge.plus") }
                        .font(.footnote)
                }
            }
        } footer: {
            if !cls.orgModel {
                Text("従来のクラスです。生徒の追加や、コードの再発行は、Web 版で行ってください。")
            }
        }
    }

    // MARK: 読み込み・操作

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            if let latest = try? await teacher.getClass(cls.id) { cls = latest }
            notices = (try? await teacher.announcements(cls.id)) ?? []
            roster = (try? await teacher.roster(cls)) ?? []
            assignments = try await teacher.assignments(cls.id)
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    /// 書きこみをして、読みなおす
    private func run(_ work: () async throws -> Void) async {
        do {
            try await work()
            await load()
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func rename() async {
        await run { try await teacher.renameClass(cls.id, to: newName) }
    }
}

/// お知らせを作る・直す
private struct NoticeEditor: View {
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss
    let cid: String
    let existing: ClassNotice?
    let onSaved: () -> Void

    @State private var title = ""
    @State private var text = ""
    @State private var pinned = false
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("題名（例: 来週の小テストについて）", text: $title)
                    TextField("本文（省略できます）", text: $text, axis: .vertical)
                        .lineLimit(4...10)
                    Toggle("先頭に固定する", isOn: $pinned)
                } footer: {
                    Text("クラスの生徒の画面に出ます。")
                }
                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
            }
            .navigationTitle(existing == nil ? "お知らせを配信" : "お知らせを直す")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("やめる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(existing == nil ? "配信する" : "保存") { Task { await save() } }
                        .disabled(busy || title.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .onAppear {
                if let e = existing { title = e.title; text = e.body; pinned = e.pinned }
            }
        }
    }

    private func save() async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            try await teacher.saveNotice(cid, existing: existing, title: title, body: text, pinned: pinned)
            onSaved()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

/// 学校の名簿から、生徒をクラスに入れる
private struct RosterPicker: View {
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss
    let cls: TeachClass
    let current: [RosterEntry]
    let onDone: () -> Void

    @State private var people: [SchoolPerson] = []
    @State private var selected = Set<String>()
    @State private var loading = true
    @State private var busy = false
    @State private var errorText: String?

    private var candidates: [SchoolPerson] {
        let have = Set(current.map(\.id))
        return people.filter { $0.active && !have.contains($0.id) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
                if loading {
                    HStack(spacing: 12) { ProgressView(); Text("読み込み中…") }
                } else if candidates.isEmpty {
                    Text("入れられる生徒がいません。学校の名簿にいる生徒は、もうみんな入っています。").foregroundStyle(.secondary)
                } else {
                    Section {
                        ForEach(candidates) { p in
                            Button {
                                if selected.contains(p.id) { selected.remove(p.id) } else { selected.insert(p.id) }
                            } label: {
                                HStack {
                                    Image(systemName: selected.contains(p.id) ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(selected.contains(p.id) ? Color.skBlue : Color.secondary)
                                    Text(p.name).foregroundStyle(.primary)
                                    Spacer()
                                    Text(p.claimed ? "参加ずみ" : "コード待ち").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    } header: {
                        HStack {
                            Text("学校の名簿の生徒")
                            Spacer()
                            Button(selected.count == candidates.count ? "選びなおす" : "全員を選ぶ") {
                                if selected.count == candidates.count { selected = [] } else { selected = Set(candidates.map(\.id)) }
                            }
                            .font(.footnote)
                        }
                    }
                }
            }
            .navigationTitle("名簿から入れる")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("やめる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("入れる（\(selected.count)）") { Task { await enroll() } }
                        .disabled(busy || selected.isEmpty)
                }
            }
            .task {
                do {
                    people = try await teacher.schoolStudents(cls.schoolId)
                } catch {
                    errorText = ClassService.explain(error)
                }
                loading = false
            }
        }
    }

    private func enroll() async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            _ = try await teacher.enroll(cls, people: people.filter { selected.contains($0.id) })
            onDone()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}
