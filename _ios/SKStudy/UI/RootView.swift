import SwiftUI

/// プロファイルごとに、下のタブバーの中身が変わる（Web 版 SK Study のメニューと同じ考え方）。
///   個人 … ホーム・単語帳・マイ単語帳・設定
///   生徒 … ホーム・クラス・設定
///   先生 … クラス（先生）・ホーム・設定
///   総合管理者 … 学校の管理・設定
struct RootView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var teacher: TeacherService
    @EnvironmentObject var admin: AdminService
    @EnvironmentObject var profile: ProfileService
    @State private var tab = 0

    var body: some View {
        let p = profile.active
        TabView(selection: $tab) {
            switch p.kind {
            case .personal:
                HomeView().tabItem { Label("ホーム", systemImage: "house.fill") }.tag(0)
                SetsView().tabItem { Label("単語帳", systemImage: "books.vertical.fill") }.tag(1)
                MineView().tabItem { Label("マイ単語帳", systemImage: "square.and.pencil") }.tag(2)
                SettingsView().tabItem { Label("設定", systemImage: "gearshape.fill") }.tag(3)
            case .student:
                ClassesView().tabItem { Label("クラス", systemImage: "person.3.fill") }.tag(0)
                HomeView().tabItem { Label("学習", systemImage: "house.fill") }.tag(1)
                SettingsView().tabItem { Label("設定", systemImage: "gearshape.fill") }.tag(2)
            case .teacher, .legacyTeacher:
                TeachView().tabItem { Label("クラス", systemImage: "graduationcap.fill") }.tag(0)
                HomeView().tabItem { Label("学習", systemImage: "house.fill") }.tag(1)
                SettingsView().tabItem { Label("設定", systemImage: "gearshape.fill") }.tag(2)
            case .admin:
                AdminView().tabItem { Label("学校の管理", systemImage: "building.columns.fill") }.tag(0)
                SettingsView().tabItem { Label("設定", systemImage: "gearshape.fill") }.tag(1)
            }
        }
        .id(p.id)   // プロファイルを替えたら、画面を作り直す
        .onChange(of: p.id) { _, _ in tab = 0; teacher.activeSchool = p.kind == .teacher ? p.schoolId : nil }
        .onAppear { teacher.activeSchool = p.kind == .teacher ? p.schoolId : nil }
        .fullScreenCover(item: $store.activeSession) { config in
            StudySessionView(config: config, store: store)
        }
    }
}
