import SwiftUI

@main
struct SKStudyApp: App {
    @StateObject private var store = StudyStore()
    @StateObject private var speaker = Speaker()
    @StateObject private var account = AccountService()
    @StateObject private var classes = ClassService()
    @StateObject private var teacher = TeacherService()
    @StateObject private var admin = AdminService()
    @StateObject private var profile = ProfileService()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(speaker)
                .environmentObject(account)
                .environmentObject(classes)
                .environmentObject(teacher)
                .environmentObject(admin)
                .environmentObject(profile)
                .tint(.skBlue)
                .preferredColorScheme(store.prefs.theme.scheme)
                .task(id: account.status) {
                    if account.isReady {
                        await teacher.refresh()
                        await admin.refresh()
                        await profile.refresh(teacher: teacher, admin: admin)
                    } else {
                        teacher.clear(); admin.clear(); profile.reset()
                    }
                }
                .task {
                    store.loadSkSets()
                    await store.syncNow()
                }
        }
    }
}
