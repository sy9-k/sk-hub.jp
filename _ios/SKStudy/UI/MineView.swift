import SwiftUI

/// マイ単語帳（自分で作った・コピーした単語帳）
struct MineView: View {
    @EnvironmentObject var store: StudyStore
    @State private var editing: WordSet?
    @State private var creating = false
    @State private var deleting: WordSet?

    var body: some View {
        NavigationStack {
            Group {
                if store.mySets.isEmpty {
                    ContentUnavailableView {
                        Label("マイ単語帳はまだありません", systemImage: "square.and.pencil")
                    } description: {
                        Text("自分で単語帳を作れます。SK の単語帳をコピーして、アレンジすることもできます。")
                    } actions: {
                        Button("単語帳を作る") { creating = true }.skProminentButton()
                    }
                } else {
                    List {
                        ForEach(store.mySets) { set in
                            NavigationLink(value: set.id) {
                                HStack(spacing: 12) {
                                    LangBadge(set: set, size: 40)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(set.title)
                                        Text("\(set.langDisplayName) ・ \(set.words.count) 語")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing) {
                                Button(role: .destructive) { deleting = set } label: { Label("削除", systemImage: "trash") }
                                Button { editing = set } label: { Label("編集", systemImage: "pencil") }.tint(.skBlue)
                            }
                        }
                    }
                }
            }
            .navigationTitle("マイ単語帳")
            .profileSwitcher()
            .navigationDestination(for: String.self) { SetDetailView(setID: $0) }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { creating = true } label: { Label("単語帳を作る", systemImage: "plus") }
                }
            }
            .sheet(isPresented: $creating) { SetEditorView(existing: nil) }
            .sheet(item: $editing) { SetEditorView(existing: $0) }
            .confirmationDialog(
                "「\(deleting?.title ?? "")」を削除しますか？",
                isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                titleVisibility: .visible
            ) {
                Button("削除", role: .destructive) {
                    if let d = deleting { store.deleteMySet(d.id) }
                    deleting = nil
                }
                Button("キャンセル", role: .cancel) { deleting = nil }
            } message: {
                Text("覚えぐあいの記録も消えます。")
            }
        }
    }
}
