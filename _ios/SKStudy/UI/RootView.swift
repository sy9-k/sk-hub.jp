import SwiftUI

struct RootView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var teacher: TeacherService

    var body: some View {
        // iOS 26 でビルドすると、タブバーは自動で Liquid Glass になる
        TabView {
            HomeView()
                .tabItem { Label("ホーム", systemImage: "house.fill") }
            SetsView()
                .tabItem { Label("単語帳", systemImage: "books.vertical.fill") }
            ClassesView()
                .tabItem { Label("クラス", systemImage: "person.3.fill") }
            if teacher.isTeacher {
                TeachView()
                    .tabItem { Label("先生", systemImage: "graduationcap.fill") }
            }
            MineView()
                .tabItem { Label("マイ単語帳", systemImage: "square.and.pencil") }
            SettingsView()
                .tabItem { Label("設定", systemImage: "gearshape.fill") }
        }
        .fullScreenCover(item: $store.activeSession) { config in
            StudySessionView(config: config, store: store)
        }
    }
}
