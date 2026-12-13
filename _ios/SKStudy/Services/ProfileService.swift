import Foundation
import FirebaseAuth
import FirebaseFirestore
import SwiftUI

/// プロファイル。Web 版 SK Study と同じく、個人 / 学校の生徒 / 学校の先生 / 総合管理者 を完全に分け、
/// プロファイルごとに下のタブバーの中身が変わる。
struct StudyProfile: Identifiable, Hashable {
    enum Kind: String { case personal, student, teacher, legacyTeacher, admin }
    let kind: Kind
    var schoolId: String = ""
    var schoolName: String = ""

    var id: String {
        switch kind {
        case .personal: return "personal"
        case .student: return "student:\(schoolId)"
        case .teacher: return "teacher:\(schoolId)"
        case .legacyTeacher: return "legacyTeacher"
        case .admin: return "admin"
        }
    }
    var title: String {
        switch kind {
        case .personal: return "個人"
        case .student: return schoolName.isEmpty ? "学校（生徒）" : schoolName
        case .teacher: return schoolName.isEmpty ? "学校（先生）" : schoolName
        case .legacyTeacher: return "先生"
        case .admin: return "総合管理者"
        }
    }
    var subtitle: String {
        switch kind {
        case .personal: return "自分だけの学習"
        case .student: return "生徒"
        case .teacher, .legacyTeacher: return "先生"
        case .admin: return "学校の管理"
        }
    }
    var symbol: String {
        switch kind {
        case .personal: return "person.crop.circle"
        case .student: return "backpack"
        case .teacher, .legacyTeacher: return "graduationcap"
        case .admin: return "building.columns"
        }
    }
}

@MainActor
final class ProfileService: ObservableObject {
    @Published private(set) var profiles: [StudyProfile] = [StudyProfile(kind: .personal)]
    @Published private(set) var activeID: String = UserDefaults.standard.string(forKey: "sk_profile") ?? "personal"

    var active: StudyProfile { profiles.first { $0.id == activeID } ?? profiles[0] }

    func select(_ p: StudyProfile) {
        activeID = p.id
        UserDefaults.standard.set(p.id, forKey: "sk_profile")
    }

    /// ログインしている人の、使えるプロファイルを集める
    func refresh(teacher: TeacherService, admin: AdminService) async {
        var list = [StudyProfile(kind: .personal)]
        if let uid = Auth.auth().currentUser?.uid,
           let snap = try? await Firestore.firestore().collection("accounts").document(uid).collection("studyOrgs").getDocuments() {
            let docs = snap.documents.sorted { ($0.data()["schoolName"] as? String ?? "") < ($1.data()["schoolName"] as? String ?? "") }
            for d in docs {
                let data = d.data()
                let name = data["schoolName"] as? String ?? ""
                if ClassService.linkPid(data, "student") != nil {
                    list.append(StudyProfile(kind: .student, schoolId: d.documentID, schoolName: name))
                }
                if ClassService.linkPid(data, "teacher") != nil {
                    list.append(StudyProfile(kind: .teacher, schoolId: d.documentID, schoolName: name))
                }
            }
        }
        if teacher.isLegacyTeacher { list.append(StudyProfile(kind: .legacyTeacher)) }
        if admin.isAdmin { list.append(StudyProfile(kind: .admin)) }
        profiles = list
        if !list.contains(where: { $0.id == activeID }) { activeID = "personal" }
    }

    func reset() {
        profiles = [StudyProfile(kind: .personal)]
        activeID = "personal"
    }
}

/// どの画面の左上にも置く、プロファイル切り替え
struct ProfileSwitcher: ViewModifier {
    @EnvironmentObject var profile: ProfileService
    @EnvironmentObject var account: AccountService
    @State private var joining = false

    func body(content: Content) -> some View {
        content
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Picker("プロファイル", selection: Binding(get: { profile.activeID }, set: { id in
                            if let p = profile.profiles.first(where: { $0.id == id }) { profile.select(p) }
                        })) {
                            ForEach(profile.profiles) { p in
                                Label("\(p.title)（\(p.subtitle)）", systemImage: p.symbol).tag(p.id)
                            }
                        }
                        if account.isReady {
                            Divider()
                            Button { joining = true } label: { Label("コードで学校・クラスに参加", systemImage: "key") }
                        }
                    } label: {
                        Label(profile.active.title, systemImage: profile.active.symbol)
                            .labelStyle(.titleAndIcon)
                    }
                    .accessibilityLabel("プロファイルを切り替え。いまは \(profile.active.title)")
                }
            }
            .sheet(isPresented: $joining) {
                JoinView { }
            }
    }
}

extension View {
    func profileSwitcher() -> some View { modifier(ProfileSwitcher()) }
}
