import SwiftUI

struct HomeView: View {
    @EnvironmentObject var store: StudyStore

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    goalCard
                    HStack(spacing: 12) {
                        StatTile(value: "\(overall.streak)", unit: "日", label: "続けた日数", systemImage: "flame.fill", color: .orange)
                        StatTile(value: "\(overall.mastered)", unit: "語", label: "覚えた単語", systemImage: "checkmark.seal.fill", color: .green)
                        StatTile(value: "\(overall.learned)", unit: "語", label: "学習した単語", systemImage: "book.fill", color: .skBlue)
                    }
                    reviewCard
                    if !store.skSets.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("単語帳").font(.headline).padding(.horizontal, 4)
                            ForEach(store.skSets) { set in
                                NavigationLink(value: set.id) { SetRow(set: set) }
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .padding()
            }
            .background(SKBackground())
            .navigationTitle("SK Study")
            .profileSwitcher()
            .navigationDestination(for: String.self) { SetDetailView(setID: $0) }
        }
    }

    private var overall: Overall { store.overall() }

    private var goalCard: some View {
        let goal = max(store.prefs.dailyGoal, 1)
        let today = overall.today
        return HStack(spacing: 20) {
            ZStack {
                RingView(value: Double(today) / Double(goal), lineWidth: 12)
                VStack(spacing: 0) {
                    Text("\(today)").font(.system(size: 32, weight: .bold, design: .rounded))
                    Text("/ \(goal)").font(.caption).foregroundStyle(.secondary)
                }
            }
            .frame(width: 104, height: 104)
            VStack(alignment: .leading, spacing: 6) {
                Text("今日の目標").font(.headline)
                Text(today >= goal ? "目標を達成しました！" : "あと \(goal - today) 問で達成です")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .skGlass(cornerRadius: 28)
    }

    private var reviewCard: some View {
        let due = store.dueCount
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Image(systemName: "arrow.triangle.2.circlepath").font(.title2).foregroundStyle(Color.skBlue)
                VStack(alignment: .leading, spacing: 2) {
                    Text("今日の復習").font(.headline)
                    Text(due > 0 ? "\(due) 語の復習の日が来ています" : "今日の復習はありません")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer()
            }
            Button {
                store.activeSession = SessionConfig(setID: nil, mode: .learn)
            } label: {
                Text("復習をはじめる").frame(maxWidth: .infinity)
            }
            .skProminentButton()
            .controlSize(.large)
            .disabled(due == 0)
        }
        .padding(20)
        .skGlass(cornerRadius: 28)
    }
}

struct StatTile: View {
    let value: String
    let unit: String
    let label: String
    let systemImage: String
    let color: Color

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: systemImage).foregroundStyle(color)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text(value).font(.system(size: 24, weight: .bold, design: .rounded))
                Text(unit).font(.caption).foregroundStyle(.secondary)
            }
            Text(label).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
        .skGlass(cornerRadius: 20)
        .accessibilityElement(children: .combine)
    }
}

/// 単語帳の 1 行
struct SetRow: View {
    @EnvironmentObject var store: StudyStore
    let set: WordSet

    var body: some View {
        let s = store.stats(of: set)
        HStack(spacing: 14) {
            LangBadge(set: set)
            VStack(alignment: .leading, spacing: 4) {
                Text(set.title).font(.headline).foregroundStyle(.primary).lineLimit(2)
                Text("\(set.langDisplayName) ・ \(s.total) 語\(s.due > 0 ? " ・ 復習 \(s.due)" : "")")
                    .font(.caption).foregroundStyle(.secondary)
                ProgressView(value: Double(s.memory), total: 100)
                    .tint(.skBlue)
            }
            Text("\(s.memory)%").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
            Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.tertiary)
        }
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .contentShape(Rectangle())
    }
}
