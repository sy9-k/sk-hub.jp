import SwiftUI

/// SK の単語帳の一覧
struct SetsView: View {
    @EnvironmentObject var store: StudyStore
    @State private var query = ""

    private var filtered: [WordSet] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return store.skSets }
        return store.skSets.filter {
            $0.title.localizedCaseInsensitiveContains(q) || $0.words.contains { $0.w.localizedCaseInsensitiveContains(q) || $0.m.contains(q) }
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if store.skSets.isEmpty {
                    ContentUnavailableView("単語帳を読み込めません", systemImage: "books.vertical", description: Text(store.loadError ?? "読み込み中…"))
                } else if filtered.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else {
                    List {
                        ForEach(["en", "ko", "zh"], id: \.self) { lang in
                            let sets = filtered.filter { $0.lang == lang }
                            if !sets.isEmpty {
                                Section(sets[0].langDisplayName) {
                                    ForEach(sets) { set in
                                        NavigationLink(value: set.id) { row(set) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("単語帳")
            .profileSwitcher()
            .searchable(text: $query, prompt: "単語帳・単語を探す")
            .navigationDestination(for: String.self) { SetDetailView(setID: $0) }
        }
    }

    private func row(_ set: WordSet) -> some View {
        let s = store.stats(of: set)
        return HStack(spacing: 12) {
            LangBadge(set: set, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text(set.title).font(.body)
                Text("\(set.level.map { $0 + " ・ " } ?? "")\(s.total) 語 ・ 記憶度 \(s.memory)%")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}
