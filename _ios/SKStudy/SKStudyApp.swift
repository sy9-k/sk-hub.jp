import SwiftUI

@main
struct SKStudyApp: App {
    @StateObject private var store = StudyStore()
    @StateObject private var speaker = Speaker()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .environmentObject(speaker)
                .tint(.skBlue)
                .preferredColorScheme(store.prefs.theme.scheme)
                .task {
                    store.loadSkSets()
                    await store.syncNow()
                }
        }
    }
}
