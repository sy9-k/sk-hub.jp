import SwiftUI

/// クラスのタブ。入っているクラスの一覧と、コードでの参加
struct ClassesView: View {
    @EnvironmentObject var account: AccountService
    @EnvironmentObject var classes: ClassService

    @State private var refs: [ClassRef] = []
    @State private var loading = false
    @State private var loadedOnce = false
    @State private var errorText: String?
    @State private var joining = false

    var body: some View {
        NavigationStack {
            Group {
                if !account.isReady {
                    ContentUnavailableView {
                        Label("アカウントの準備が必要です", systemImage: "person.crop.circle.badge.exclamationmark")
                    } description: {
                        Text("学校やクラスで使うには、SK Hub Systems のアカウントでログインして、SK Study に接続してください。")
                    } actions: {
                        NavigationLink("アカウントを開く") { AccountView() }.skProminentButton()
                    }
                } else if loading && !loadedOnce {
                    ProgressView("読み込み中…")
                } else if refs.isEmpty {
                    ContentUnavailableView {
                        Label("まだ、クラスに入っていません", systemImage: "person.3")
                    } description: {
                        Text(errorText ?? "先生からもらった、6 けたの専用コードを入れると、クラスの課題が出ます。")
                    } actions: {
                        Button("コードを入れる") { joining = true }.skProminentButton()
                    }
                } else {
                    List {
                        if let errorText {
                            Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                        }
                        Section {
                            ForEach(refs) { ref in
                                NavigationLink(value: ref) {
                                    HStack(spacing: 12) {
                                        Image(systemName: "person.3.fill")
                                            .foregroundStyle(Color.skBlue)
                                            .frame(width: 32)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(ref.name.isEmpty ? "クラス" : ref.name)
                                            if !ref.teacherName.isEmpty {
                                                Text(ref.teacherName).font(.caption).foregroundStyle(.secondary)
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
            .navigationTitle("クラス")
            .profileSwitcher()
            .navigationDestination(for: ClassRef.self) { ClassDetailView(ref: $0) }
            .toolbar {
                if account.isReady {
                    ToolbarItem(placement: .primaryAction) {
                        Button { joining = true } label: { Label("コードを入れる", systemImage: "plus") }
                    }
                }
            }
            .sheet(isPresented: $joining) {
                JoinView { Task { await load() } }
            }
        }
        .task(id: account.status) {
            if account.isReady { await load() }
        }
    }

    private func load() async {
        loading = true
        defer { loading = false; loadedOnce = true }
        do {
            refs = try await classes.myClasses()
            errorText = nil
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}

/// 専用コードで、学校・クラスに参加する
struct JoinView: View {
    @EnvironmentObject var classes: ClassService
    @EnvironmentObject var teacher: TeacherService
    @Environment(\.dismiss) private var dismiss
    let onJoined: () -> Void

    @State private var code = ""
    @State private var info: JoinInfo?
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        NavigationStack {
            Form {
                if let info {
                    Section {
                        LabeledContent("名前") { Text(info.personName.isEmpty ? "—" : info.personName).foregroundStyle(.secondary) }
                        LabeledContent("参加する先") { Text(info.targetName.isEmpty ? "—" : info.targetName).foregroundStyle(.secondary) }
                    } header: {
                        Text("このコードで参加します")
                    } footer: {
                        Text("この名前の人（あなた）として参加します。ちがう人のコードなら、「やめる」を押してください。")
                    }
                    Section {
                        Button {
                            Task { await join(info) }
                        } label: {
                            if busy { ProgressView() } else { Text("参加する") }
                        }
                        .disabled(busy)
                        Button("やめる", role: .cancel) { self.info = nil; errorText = nil }
                    }
                } else {
                    Section {
                        TextField("専用コード（6 けた）", text: $code)
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .font(.title3.monospaced())
                            .submitLabel(.search)
                            .onSubmit { Task { await lookup() } }
                    } footer: {
                        Text("先生または学校の管理者から、あなた専用のコードをもらってください。先生のコードなら、「先生」タブが増えます。")
                    }
                    Section {
                        Button {
                            Task { await lookup() }
                        } label: {
                            if busy { ProgressView() } else { Text("コードを確かめる") }
                        }
                        .disabled(busy || ClassService.normalize(code).count != 6)
                    }
                }
                if let errorText {
                    Section { Text(errorText).font(.footnote).foregroundStyle(.red) }
                }
            }
            .navigationTitle("コードを入れる")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } }
            }
        }
    }

    private func lookup() async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            info = try await classes.lookup(code)
        } catch {
            errorText = ClassService.explain(error)
        }
    }

    private func join(_ info: JoinInfo) async {
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            try await classes.join(info)
            await teacher.refresh()
            onJoined()
            dismiss()
        } catch {
            errorText = ClassService.explain(error)
        }
    }
}
