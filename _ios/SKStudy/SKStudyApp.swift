import SwiftUI

@main
struct SKStudyApp: App {
    @StateObject private var store = StudyStore()
    @StateObject private var speaker = Speaker()
    @StateObject private var account = AccountService()
    @StateObject private var classes = ClassService()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(speaker)
                .environmentObject(account)
                .environmentObject(classes)
                .tint(.skBlue)
                .preferredColorScheme(store.prefs.theme.scheme)
                .task {
                    store.loadSkSets()
                    await store.syncNow()
                }
        }
    }
}
