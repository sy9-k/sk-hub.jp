import SwiftUI

@main
struct SKStudyApp: App {
    @StateObject private var store = StudyStore()
    @StateObject private var speaker = Speaker()
    @StateObject private var account = AccountService()
    @StateObject private var classes = ClassService()
    @StateObject private var teacher = TeacherService()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(speaker)
                .environmentObject(account)
                .environmentObject(classes)
                .environmentObject(teacher)
                .tint(.skBlue)
                .preferredColorScheme(store.prefs.theme.scheme)
                .task(id: account.status) {
                    if account.isReady { await teacher.refresh() } else { teacher.clear() }
                }
                .task {
                    store.loadSkSets()
                    await store.syncNow()
                }
        }
    }
}
