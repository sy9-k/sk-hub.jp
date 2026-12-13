import SwiftUI

/// 総合管理者のタブ。学校の一覧と、学校の作成
struct AdminView: View {
    @EnvironmentObject var admin: AdminService

    @State private var schools: [AdminSchool] = []
    @State private var loading = false
    @State private var loadedOnce = false
    @State private var errorText: String?
    @State private var creating = false
    @State private var newName = ""

    var body: some View {
        NavigationStack {
            Group {
                if loading && !loadedOnce {
                    ProgressView("読み込み中…")
                } else if schools.isEmpty {
                    ContentUnavailableView {
                        Label("学校がありません", systemImage: "building.columns")
                    } description: {
                        Text(errorText ?? "「＋」で学校を作ると、生徒や先生の名簿とクラスを管理できます。")
                    } actions: {
                        Button("学校を作る") { creating = true }.buttonStyle(.borderedProminent)
                    }
                } else {
                    List {
                        if let errorText { Section { Text(errorText).font(.footnote).foregroundStyle(.red) } }
                        Section("学校（\(schools.count)）") {
                            ForEach(schools) { s in
                                NavigationLink(value: s) {
                                    Label(s.name, systemImage: "building.columns")
                                }
                            }
                        }
                    }
                    .refreshable { await load() }
                }
            }
            .navigationTitle("学校の管理")
            .profileSwitcher()
            .navigationDestination(for: AdminSchool.self) { AdminSchoolView(school: $0, onChanged: { Task { await load() } }) }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { newName = ""; creating = true } label: { Label("学校を作る", systemImage: "plus") }
                }
            }
            .alert("学校を作る", isPresented: $creating) {
                TextField("学校の名前", text: $newName)
                Button("作る") { Task { await create() } }
                Button("キャンセル", role: .cancel) {}
            }
        }
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false; loadedOnce = true }
        do { schools = try await admin.schools(); errorText = nil } catch { errorText = ClassService.explain(error) }
    }

    private func create() async {
        do { try await admin.createSchool(name: newName); await load() } catch { errorText = ClassService.explain(error) }
    }
}

/// 学校の中。名簿（生徒・先生）とクラス
struct AdminSchoolView: View {
    let school: AdminSchool
    let onChanged: () -> Void
    @EnvironmentObject var admin: AdminService
    @State private var name: String
    @State private var renaming = false
    @State private var errorText: String?

    init(school: AdminSchool, onChanged: @escaping () -> Void) {
        self.school = school
        self.onChanged = onChanged
        _name = State(initialValue: school.name)
    }

    var body: some View {
        List {
            Section("名簿") {
                NavigationLink { AdminPeopleView(school: current, role: "student") } label: { Label("生徒", systemImage: "backpack") }
                NavigationLink { AdminPeopleView(school: current, role: "teacher") } label: { Label("先生", systemImage: "graduationcap") }
            }
            Section("クラス") {
                NavigationLink { AdminClassesView(school: current) } label: { Label("クラスと担任", systemImage: "person.3") }
            }
            if let errorText { Section { Text(errorText).font(.footnote).foregroundStyle(.red) } }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { renaming = true } label: { Label("名前を変える", systemImage: "pencil") }
            }
        }
        .alert("学校の名前", isPresented: $renaming) {
            TextField("学校の名前", text: $name)
            Button("保存") {
                Task {
                    do { try await admin.renameSchool(school, to: name); onChanged(); errorText = nil } catch { errorText = ClassService.explain(error) }
                }
            }
            Button("キャンセル", role: .cancel) { name = school.name }
        }
    }

    private var current: AdminSchool { AdminSchool(id: school.id, name: name) }
}

/// 名簿。専用コードを見る・配る、名前の変更、停止、結びつけの解除、削除
struct AdminPeopleView: View {
    let school: AdminSchool
    let role: String
    @EnvironmentObject var admin: AdminService

    @State private var people: [AdminPerson] = []
    @State private var codes: [String: String] = [:]
    @State private var loading = false
    @State private var errorText: String?
    @State private var adding = false
    @State private var issued: [IssuedCode] = []
    @State private var showIssued = false
    @State private var renaming: AdminPerson?
    @State private var renameText = ""
    @State private var deleting: AdminPerson?
    @State private var releasing: AdminPerson?

    private var roleLabel: String { role == "teacher" ? "先生" : "生徒" }

    var body: some View {
        List {
            if let errorText { Section { Text(errorText).font(.footnote).foregroundStyle(.red) } }
            if people.isEmpty && !loading {
                ContentUnavailableView("\(roleLabel)がいません", systemImage: "person.crop.circle.badge.plus",
                                       description: Text("「＋」で名前を貼り付けて、まとめて作れます。専用コードを本人に渡すと、本人のアカウントに結びつきます。"))
            }
            ForEach(people) { p in
                row(p)
                    .swipeActions(edge: .trailing) {
                        Button(role: .destructive) { deleting = p } label: { Label("削除", systemImage: "trash") }
                        Button { renameText = p.name; renaming = p } label: { Label("名前", systemImage: "pencil") }.tint(.orange)
                    }
                    .swipeActions(edge: .leading) {
                        if !p.claimed {
                            Button { Task { await reissue(p) } } label: { Label("コード再発行", systemImage: "arrow.triangle.2.circlepath") }.tint(.blue)
                        } else {
                            Button { releasing = p } label: { Label("結びつけを外す", systemImage: "link.badge.plus") }.tint(.indigo)
                        }
                    }
            }
        }
        .overlay { if loading && people.isEmpty { ProgressView() } }
        .navigationTitle(roleLabel)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { adding = true } label: { Label("\(roleLabel)を追加", systemImage: "plus") }
            }
            ToolbarItem(placement: .secondaryAction) {
                ShareLink(item: codeSheet) { Label("コード一覧を共有", systemImage: "square.and.arrow.up") }
                    .disabled(codes.isEmpty)
            }
        }
        .sheet(isPresented: $adding) {
            AddPeopleSheet(school: school, role: role) { made in
                issued = made; showIssued = true; Task { await load() }
            }
        }
        .sheet(isPresented: $showIssued) { IssuedCodesSheet(items: issued, roleLabel: roleLabel, schoolName: school.name) }
        .alert("名前を変える", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("名前", text: $renameText)
            Button("保存") { if let p = renaming { Task { await rename(p) } } }
            Button("キャンセル", role: .cancel) {}
        } message: {
            if let p = renaming, !p.claimed { Text("まだ使われていないので、専用コードも新しくなります。") }
        }
        .confirmationDialog("名簿から削除しますか？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible) {
            Button("削除", role: .destructive) { if let p = deleting { Task { await remove(p) } } }
            Button("キャンセル", role: .cancel) {}
        } message: {
            Text("入っているクラスの在籍・担任も外れます。提出した答えは残ります。")
        }
        .confirmationDialog("結びつけを外しますか？", isPresented: Binding(get: { releasing != nil }, set: { if !$0 { releasing = nil } }),
                            titleVisibility: .visible) {
            Button("外して新しいコードを作る", role: .destructive) { if let p = releasing { Task { await release(p) } } }
            Button("キャンセル", role: .cancel) {}
        } message: {
            Text("そのアカウントは、このユーザーを使えなくなります。名簿・クラスの在籍・提出は残ります。")
        }
        .task { await load() }
    }

    private func row(_ p: AdminPerson) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(p.name).font(.body)
                Spacer()
                if p.suspended { Text("停止中").font(.caption).foregroundStyle(.orange) }
                Text(p.claimed ? "使用中" : "未使用").font(.caption)
                    .foregroundStyle(p.claimed ? Color.green : Color.secondary)
            }
            if let code = codes[p.id] {
                HStack {
                    Text(code).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                    Spacer()
                    Button { UIPasteboard.general.string = code } label: { Image(systemName: "doc.on.doc") }
                        .buttonStyle(.borderless).accessibilityLabel("コードをコピー")
                }
            }
        }
        .padding(.vertical, 2)
        .contextMenu {
            Button { Task { await toggleSuspend(p) } } label: {
                Label(p.suspended ? "停止を解く" : "停止する", systemImage: p.suspended ? "play.circle" : "pause.circle")
            }
        }
    }

    private var codeSheet: String {
        people.compactMap { p in codes[p.id].map { "\(p.name)　\($0)" } }.joined(separator: "\n")
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let all = try await admin.people(school)
            people = all.filter { $0.role == role }
            codes = await admin.codes(school, for: people)
            errorText = nil
        } catch { errorText = ClassService.explain(error) }
    }

    private func run(_ work: () async throws -> Void) async {
        do { try await work(); errorText = nil } catch { errorText = ClassService.explain(error) }
        await load()
    }

    private func rename(_ p: AdminPerson) async { await run { _ = try await admin.rename(school, person: p, to: renameText) } }
    private func reissue(_ p: AdminPerson) async { await run { _ = try await admin.reissue(school, person: p) } }
    private func release(_ p: AdminPerson) async { await run { _ = try await admin.release(school, person: p) } }
    private func remove(_ p: AdminPerson) async { await run { try await admin.delete(school, person: p) } }
    private func toggleSuspend(_ p: AdminPerson) async { await run { try await admin.setSuspended(school, person: p, !p.suspended) } }
}

/// 名前を貼り付けて、まとめて作る
struct AddPeopleSheet: View {
    let school: AdminSchool
    let role: String
    let onDone: ([IssuedCode]) -> Void
    @EnvironmentObject var admin: AdminService
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var busy = false
    @State private var errorText: String?

    private var names: [String] {
        text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextEditor(text: $text).frame(minHeight: 200)
                } header: {
                    Text("名前（1 行に 1 人）")
                } footer: {
                    Text("表計算ソフトの名前の列を、そのまま貼り付けられます。\(names.count) 人")
                }
                if let errorText { Section { Text(errorText).foregroundStyle(.red).font(.footnote) } }
            }
            .navigationTitle(role == "teacher" ? "先生を追加" : "生徒を追加")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("キャンセル") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("作る") { Task { await make() } }.disabled(names.isEmpty || busy)
                }
            }
            .interactiveDismissDisabled(busy)
        }
    }

    private func make() async {
        busy = true
        defer { busy = false }
        do {
            let made = try await admin.createPeople(school, role: role, names: names)
            dismiss()
            onDone(made)
        } catch { errorText = ClassService.explain(error) }
    }
}

/// 作ったばかりのコード。コピー・共有できる
struct IssuedCodesSheet: View {
    let items: [IssuedCode]
    let roleLabel: String
    let schoolName: String
    @Environment(\.dismiss) private var dismiss

    private var text: String {
        "【\(schoolName)・\(roleLabel)の専用コード】\n" + items.map { "\($0.name)　\($0.code)" }.joined(separator: "\n")
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(items) { it in
                        HStack {
                            Text(it.name)
                            Spacer()
                            Text(it.code).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        }
                    }
                } footer: {
                    Text("このコードを本人に渡してください。本人は「コードで学校・クラスに参加」から入れます。")
                }
            }
            .navigationTitle("\(items.count) 人を作りました")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完了") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { ShareLink(item: text) { Label("共有", systemImage: "square.and.arrow.up") } }
            }
        }
    }
}

/// 学校のクラスと、担任の設定
struct AdminClassesView: View {
    let school: AdminSchool
    @EnvironmentObject var admin: AdminService
    @State private var classes: [AdminClass] = []
    @State private var loading = false
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText { Section { Text(errorText).font(.footnote).foregroundStyle(.red) } }
            if classes.isEmpty && !loading {
                ContentUnavailableView("クラスがありません", systemImage: "person.3",
                                       description: Text("クラスは、先生のプロファイルで作ります。ここでは担任を設定できます。"))
            }
            ForEach(classes) { c in
                NavigationLink { AdminTeachersView(school: school, cls: c) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(c.name)
                        if !c.teacherName.isEmpty { Text(c.teacherName).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
        .overlay { if loading && classes.isEmpty { ProgressView() } }
        .navigationTitle("クラス")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do { classes = try await admin.classes(school); errorText = nil } catch { errorText = ClassService.explain(error) }
    }
}

/// クラスの担任を、先生の名簿から選ぶ
struct AdminTeachersView: View {
    let school: AdminSchool
    let cls: AdminClass
    @EnvironmentObject var admin: AdminService
    @State private var teachers: [AdminPerson] = []
    @State private var assigned: Set<String> = []
    @State private var errorText: String?

    var body: some View {
        List {
            if let errorText { Section { Text(errorText).font(.footnote).foregroundStyle(.red) } }
            Section {
                ForEach(teachers) { t in
                    Button { Task { await toggle(t) } } label: {
                        HStack {
                            Text(t.name).foregroundStyle(.primary)
                            Spacer()
                            if assigned.contains(t.id) { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
                        }
                    }
                    .disabled(t.suspended)
                    .accessibilityAddTraits(assigned.contains(t.id) ? .isSelected : [])
                }
            } footer: {
                Text("チェックのついた先生が、このクラスの担任です。先生の名簿にいない人は、先に「先生」で作ってください。")
            }
        }
        .navigationTitle(cls.name)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        do {
            teachers = try await admin.people(school).filter { $0.role == "teacher" }
            assigned = try await admin.teacherIDs(cls)
            errorText = nil
        } catch { errorText = ClassService.explain(error) }
    }

    private func toggle(_ t: AdminPerson) async {
        do {
            if assigned.contains(t.id) { try await admin.removeTeacher(school, cls: cls, personId: t.id) }
            else { try await admin.addTeacher(school, cls: cls, person: t) }
            await load()
        } catch { errorText = ClassService.explain(error) }
    }
}
