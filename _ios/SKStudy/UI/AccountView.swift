import SwiftUI

/// SK Hub Systems のアカウント（ログイン・利用の状態）
struct AccountView: View {
    @EnvironmentObject var account: AccountService
    @Environment(\.openURL) private var openURL
    @State private var confirmSignOut = false

    private func web(_ path: String) -> URL? { URL(string: "https://sk-hub.jp" + path) }

    var body: some View {
        Form {
            switch account.status {
            case .unavailable:
                Section {
                    Label("アカウントの機能は、まだ準備中です", systemImage: "wrench.and.screwdriver")
                    Text("Firebase の設定ファイル（GoogleService-Info.plist）が入っていません。入れると、ログインできるようになります。")
                        .font(.footnote).foregroundStyle(.secondary)
                }

            case .checking:
                Section {
                    HStack(spacing: 12) { ProgressView(); Text("確かめています…") }
                }

            case .signedOut:
                Section {
                    Text("学校やクラスで SK Study を使うには、SK Hub Systems のアカウントでログインします。")
                    Button {
                        Task { await account.signInWithGoogle() }
                    } label: {
                        Label("Google でログイン", systemImage: "person.crop.circle.badge.checkmark")
                    }
                    .disabled(account.busy)
                } footer: {
                    Text("いまは招待された人だけが使えます。招待されたメールアドレスの Google アカウントでログインしてください。")
                }

            case .notInvited(let reason):
                signedInHeader
                Section {
                    if reason == "not-google" {
                        Label("Google アカウントでログインしてください", systemImage: "exclamationmark.triangle")
                        Text("招待は Google アカウントのメールアドレスにだけ届きます。いったんログアウトして、Google でログインしなおしてください。")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        Label("このアカウントは、まだ招待されていません", systemImage: "envelope.badge")
                        Text("SK Study は、いまは招待した人だけが使えます。早期アクセスの登録は Web でできます。")
                            .font(.footnote).foregroundStyle(.secondary)
                        if let url = web("/waiting/?product=study") {
                            Button("早期アクセスに登録する") { openURL(url) }
                        }
                    }
                }
                signOutSection

            case .unregistered:
                signedInHeader
                Section {
                    Label("SK Hub Systems のアカウントを作ってください", systemImage: "person.badge.plus")
                    Text("はじめての人は、Web でアカウントを作って規約に同意します。終わったら、ここに戻って「確かめなおす」を押してください。")
                        .font(.footnote).foregroundStyle(.secondary)
                    if let url = web("/account/?connect=study") {
                        Button("Web でアカウントを作る") { openURL(url) }
                    }
                    Button("確かめなおす") { Task { await account.refresh() } }
                }
                signOutSection

            case .notConnected:
                signedInHeader
                Section {
                    Label("SK Study で、このアカウントを使いますか？", systemImage: "link")
                    Text("接続すると、クラスへの参加・課題の提出・採点の確認などができるようになります。いつでも Web のアカウント画面から外せます。")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button("接続する") { Task { await account.connectStudy() } }
                        .disabled(account.busy)
                }
                signOutSection

            case .ready:
                signedInHeader
                Section {
                    Label("SK Study に接続しています", systemImage: "checkmark.seal.fill")
                        .foregroundStyle(.green)
                } footer: {
                    Text("「クラス」タブで、専用コードを入れてクラスに参加できます。")
                }
                signOutSection

            case .offline:
                signedInHeaderIfAny
                Section {
                    Label("確かめられませんでした", systemImage: "wifi.exclamationmark")
                    Text("ネットワークにつながっているか確かめて、もう一度お試しください。")
                        .font(.footnote).foregroundStyle(.secondary)
                    Button("もう一度") { Task { await account.refresh() } }
                }
            }

            if let message = account.errorMessage {
                Section { Text(message).font(.footnote).foregroundStyle(.red) }
            }
        }
        .navigationTitle("アカウント")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var signedInHeader: some View {
        Section("ログイン中") {
            LabeledContent("名前") { Text(account.displayName ?? "—").foregroundStyle(.secondary) }
            LabeledContent("メール") { Text(account.email ?? "—").foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder
    private var signedInHeaderIfAny: some View {
        if account.uid != nil { signedInHeader }
    }

    private var signOutSection: some View {
        Section {
            Button("ログアウト", role: .destructive) { confirmSignOut = true }
                .confirmationDialog("ログアウトしますか？", isPresented: $confirmSignOut, titleVisibility: .visible) {
                    Button("ログアウト", role: .destructive) { account.signOut() }
                    Button("キャンセル", role: .cancel) {}
                }
        }
    }
}
