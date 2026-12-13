import SwiftUI

/// 先生のタブ。自分が担任のクラスの一覧と、クラスの作成
struct TeachView: View {
    @EnvironmentObject var teacher: TeacherService

    @State private var classes: [TeachClass] = []
    @State private var loading = false
    @State private var loadedOnce = false
    @State private var errorText: String?
    @State private var creatingIn: TeacherOrg?

    var body: some View {
        NavigationStack {
            Group {
                if loading && !loadedOnce {
                    ProgressView("読み込み中…")
                } else if classes.isEmpty {
                    ContentUnavailableView {
                        Label("担任のクラスがありません", systemImage: "person.3")
                    } description: {
                        Text(errorText ?? "「＋」でクラスを作ると、あなたが担任になります。学校の総合管理者が、あなたをクラスの担任にすることもできます。")
                    }
                } else {
                    List {
                        if let errorText {
                            Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                        }
                        Section("担任のクラス（\(classes.count)）") {
                            ForEach(classes) { c in
                                NavigationLink(value: c) {
                                    HStack(spacing: 12) {
                                        Image(systemName: "person.3.fill").foregroundStyle(Color.skBlue).frame(width: 32)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(c.name.isEmpty ? "クラス" : c.name)
                                            if !c.schoolName.isEmpty {
                                                Text(c.schoolName).font(.caption).foregroundStyle(.secondary)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .refreshable { await load() }
                }
            }
            .navigationTitle("先生")
            .profileSwitcher()
            .navigationDestination(for: TeachClass.self) { TeachClassView(cls: $0) }
            .toolbar {
                if !teacher.scopedOrgs.isEmpty {
                    ToolbarItem(placement: .primaryAction) {
                        if teacher.scopedOrgs.count == 1, let org = teacher.scopedOrgs.first {
                            Button { creatingIn = org } label: { Label("クラスを作る", systemImage: "plus") }
                        } else {
                            Menu {
                                ForEach(teacher.scopedOrgs) { org in
                                    Button(org.schoolName.isEmpty ? "学校" : org.schoolName) { creatingIn = org }
                                }
                            } label: { Label("クラスを作る", systemImage: "plus") }
                        }
                    }
                }
            }
            .sheet(item: $creatingIn) { org in
                CreateClassSheet(org: org) { Task { await load() } }
            }
        }
        .task(id: "\(teacher.activeSchool ?? "")\(teacher.orgs.count)") { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false; loadedOnce = true }
        do {
            classes = try await teacher.classes()
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

private struct CreateClassSheet: View {
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss
    let org: TeacherOrg
    let onCreated: () -> Void

    @State private var name = ""
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("例: 1 年 A 組 英語", text: $name)
                } header: {
                    Text("クラスの名前")
                } footer: {
                    Text("作ると、あなたが担任になります。生徒は、学校の名簿から入れます。（\(org.schoolName)）")
                }
                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
            }
            .navigationTitle("クラスを作る")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("やめる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("作る") { Task { await create() } }
                        .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }

    private func create() async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            _ = try await teacher.createClass(name: name, in: org)
            onCreated()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}
