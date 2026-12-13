import SwiftUI

@main
struct SKStudyApp: App {
    @StateObject private var store = StudyStore()
    @StateObject private var speaker = Speaker()
    @StateObject private var account = AccountService()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(speaker)
                .environmentObject(account)
                .tint(.skBlue)
                .preferredColorScheme(store.prefs.theme.scheme)
                .task {
                    store.loadSkSets()
                    await store.syncNow()
                }
        }
    }
}
