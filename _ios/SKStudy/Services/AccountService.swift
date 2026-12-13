import Foundation
import FirebaseCore
import FirebaseAuth
import FirebaseFirestore

/// Firebase の初期化。GoogleService-Info.plist が入っていないときは何もしない（アプリはオフラインのまま使える）
enum FirebaseBootstrap {
    static var hasConfig: Bool {
        Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist") != nil
    }

    @MainActor
    static func configure() {
        guard hasConfig, FirebaseApp.app() == nil else { return }
        FirebaseApp.configure()
    }
}

/// SK Hub Systems のアカウント（Web 版 `study/cloud.js` の `session()` と同じ順で確かめる）
///   1. Google でログインしている（招待は Google ログインだけ）
///   2. 招待されている（hub_invites/{メール}.products に study か *）
///   3. アカウントを作ってある（accounts/{uid}.termsVersion が今の規約）
///   4. SK Study に接続している（accounts/{uid}.services.study）
@MainActor
final class AccountService: ObservableObject {
    /// Web 版 assets/hub/account.js の ACCOUNT_TERMS_VERSION と同じにする
    static let termsVersion = "2026-10-14"

    enum Status: Equatable {
        case unavailable            // GoogleService-Info.plist が入っていない
        case checking
        case signedOut
        case notInvited(String)     // not-google（Google 以外）/ not-invited（招待されていない）
        case unregistered           // SK Hub Systems のアカウントが未登録（Web で作る）
        case notConnected           // SK Study に未接続（アプリ内で接続できる）
        case ready
        case offline
    }

    @Published private(set) var status: Status = .checking
    @Published private(set) var uid: String?
    @Published private(set) var email: String?
    @Published private(set) var displayName: String?
    @Published private(set) var busy = false
    @Published var errorMessage: String?

    private var listener: AuthStateDidChangeListenerHandle?

    init() {
        FirebaseBootstrap.configure()
        guard FirebaseBootstrap.hasConfig else {
            status = .unavailable
            return
        }
        // 登録した直後と、ログイン・ログアウトのたびに呼ばれる
        listener = Auth.auth().addStateDidChangeListener { [weak self] _, _ in
            Task { @MainActor in await self?.refresh() }
        }
    }

    deinit {
        if let listener { Auth.auth().removeStateDidChangeListener(listener) }
    }

    var isReady: Bool { status == .ready }

    /// 設定の一覧に出す、短い状態の文
    var accountSummary: String {
        switch status {
        case .unavailable: return "準備中"
        case .checking: return "確認中"
        case .signedOut: return "未ログイン"
        case .notInvited: return "招待が必要"
        case .unregistered: return "登録が必要"
        case .notConnected: return "未接続"
        case .ready: return "ログイン中"
        case .offline: return "確認できません"
        }
    }

    /// 状態を確かめなおす
    func refresh() async {
        guard FirebaseBootstrap.hasConfig else { status = .unavailable; return }
        guard let user = Auth.auth().currentUser else {
            uid = nil; email = nil; displayName = nil
            status = .signedOut
            return
        }
        uid = user.uid
        email = user.email
        displayName = user.displayName
        status = .checking
        do {
            let token = try await user.getIDTokenResult()
            guard token.signInProvider == "google.com" else { status = .notInvited("not-google"); return }
            guard let mail = user.email?.lowercased(), user.isEmailVerified else { status = .notInvited("not-invited"); return }

            let db = Firestore.firestore()
            let inv = try await db.collection("hub_invites").document(mail).getDocument()
            let products = (inv.data()?["products"] as? [String]) ?? []
            guard products.contains("study") || products.contains("*") else { status = .notInvited("not-invited"); return }

            let acc = try await db.collection("accounts").document(user.uid).getDocument()
            guard let data = acc.data(), (data["termsVersion"] as? String) == Self.termsVersion else {
                status = .unregistered
                return
            }
            let services = data["services"] as? [String: Any]
            status = services?["study"] != nil ? .ready : .notConnected
        } catch {
            let ns = error as NSError
            if ns.domain == FirestoreErrorDomain, ns.code == FirestoreErrorCode.permissionDenied.rawValue {
                // 招待の名簿を読めない = 招待されていない（Web 版と同じ扱い）
                status = .notInvited("not-invited")
            } else {
                status = .offline
                errorMessage = error.localizedDescription
            }
        }
    }

    /// Google でログイン（Web のログイン画面を、アプリの中で開く）
    func signInWithGoogle() async {
        guard FirebaseBootstrap.hasConfig else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let provider = OAuthProvider(providerID: "google.com")
            provider.customParameters = ["prompt": "select_account"]
            let credential = try await provider.credential(with: nil)
            _ = try await Auth.auth().signIn(with: credential)
        } catch {
            let ns = error as NSError
            // 自分で閉じたときは、エラーにしない
            if ns.domain == AuthErrorDomain, ns.code == AuthErrorCode.webContextCancelled.rawValue { return }
            errorMessage = error.localizedDescription
        }
    }

    func signOut() {
        errorMessage = nil
        try? Auth.auth().signOut()
    }

    /// SK Study に接続する（Web 版の「このアカウントで使いますか？」と同じ。accounts/{uid}.services.study）
    func connectStudy() async {
        guard let uid = Auth.auth().currentUser?.uid else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await Firestore.firestore().collection("accounts").document(uid)
                .updateData(["services.study": ["connectedAt": FieldValue.serverTimestamp()]])
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
