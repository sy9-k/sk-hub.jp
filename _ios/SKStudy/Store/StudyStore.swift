import Foundation
import SwiftUI

/// 学習の記録（覚えぐあい・学習した日・小テスト）。クラウド同期でやりとりする単位。
/// Web 版 store.js の snapshotRecords() と同じ形。
struct RecordsSnapshot: Codable, Equatable {
    var progress: [String: [String: ProgressRec]] = [:]
    var days: [String: Int] = [:]
    var tests: [TestRecord] = []
}

/// クラウド同期の差し込み口。
/// いまは何もしない実装（NoopSync）だけ。あとで Firebase（Firestore の accounts/{uid}/studyRecords/{プロファイル}）を
/// この形で実装して差しかえる。マージの規則は StudyStore.merge(remote:) に入っている。
protocol SyncService {
    /// ログイン中か
    var isSignedIn: Bool { get }
    func loadRecords() async throws -> RecordsSnapshot?
    func saveRecords(_ snapshot: RecordsSnapshot) async throws
}

struct NoopSync: SyncService {
    var isSignedIn: Bool { false }
    func loadRecords() async throws -> RecordsSnapshot? { nil }
    func saveRecords(_ snapshot: RecordsSnapshot) async throws {}
}

private struct SetsFile: Decodable {
    var sets: [WordSet]
}

/// 単語セット・覚えぐあい・設定を持つ。保存は Application Support/study.json（fileURL が nil ならメモリだけ）
@MainActor
final class StudyStore: ObservableObject {
    @Published private(set) var skSets: [WordSet] = []
    @Published private(set) var data: StudyData
    @Published private(set) var loadError: String?
    /// クラスの課題の単語帳（保存しない）
    @Published private(set) var classSets: [WordSet] = []
    /// いま開いている学習（fullScreenCover で出す）
    @Published var activeSession: SessionConfig?

    private let fileURL: URL?
    private(set) var sync: SyncService

    init(fileURL: URL? = StudyStore.defaultFileURL(), skSets: [WordSet] = [], sync: SyncService = NoopSync()) {
        self.fileURL = fileURL
        self.sync = sync
        self.skSets = skSets
        self.data = StudyData()
        if let url = fileURL, let raw = try? Data(contentsOf: url) {
            do {
                self.data = try JSONDecoder().decode(StudyData.self, from: raw)
            } catch {
                // 読めないファイルは残したまま、空から始める
                try? FileManager.default.moveItem(at: url, to: url.appendingPathExtension("bak"))
            }
        }
    }

    nonisolated static func defaultFileURL() -> URL? {
        guard let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("study.json")
    }

    // MARK: 保存

    private func save() {
        guard let url = fileURL else { return }
        do {
            let enc = JSONEncoder()
            enc.outputFormatting = [.sortedKeys]
            try enc.encode(data).write(to: url, options: .atomic)
        } catch {
            loadError = "保存できませんでした"
        }
    }

    // MARK: SK の単語帳

    func loadSkSets(bundle: Bundle = .main) {
        guard let url = bundle.url(forResource: "sets", withExtension: "json") else {
            loadError = "単語帳のデータが見つかりません"
            return
        }
        do {
            let file = try JSONDecoder().decode(SetsFile.self, from: Data(contentsOf: url))
            skSets = file.sets.map { var s = $0; s.source = "sk"; return s }
        } catch {
            loadError = "単語帳のデータを読めませんでした"
        }
    }

    // MARK: 単語セット

    var mySets: [WordSet] { data.mySets }
    var allSets: [WordSet] { skSets + data.mySets }
    func set(_ id: String) -> WordSet? { allSets.first { $0.id == id } ?? classSets.first { $0.id == id } }

    /// クラスの課題の単語帳。端末には保存せず、学習の記録（覚えぐあい）だけ、ほかの単語帳と同じように残る
    func cacheClassSet(_ set: WordSet) {
        if let i = classSets.firstIndex(where: { $0.id == set.id }) {
            classSets[i] = set
        } else {
            classSets.append(set)
        }
    }

    static func newID() -> String {
        "my-" + (0..<8).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
    }

    /// マイ単語帳を保存する（なければ追加、あれば更新）
    func upsert(_ set: WordSet) {
        var s = set
        s.title = String(s.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        s.words = s.words
            .map { w in
                var w = w
                w.w = String(w.w.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
                w.m = String(w.m.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
                w.r = w.r.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : String($0.prefix(100)) }
                w.ex = w.ex.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : String($0.prefix(300)) }
                w.exm = w.exm.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : String($0.prefix(300)) }
                return w
            }
            .filter { !$0.w.isEmpty && !$0.m.isEmpty }
        s.words = Array(s.words.prefix(1000))
        let now = Date().timeIntervalSince1970 * 1000
        s.updatedAt = now
        if let i = data.mySets.firstIndex(where: { $0.id == s.id }) {
            data.mySets[i] = s
        } else {
            s.createdAt = now
            if s.source == nil || s.source == "sk" { s.source = "mine" }
            data.mySets.append(s)
        }
        save()
    }

    func deleteMySet(_ id: String) {
        data.mySets.removeAll { $0.id == id }
        data.progress[id] = nil
        save()
    }

    /// SK の単語帳をマイ単語帳にコピーする（覚えぐあいも引きつぐ）
    @discardableResult
    func copyToMine(_ set: WordSet) -> WordSet {
        var copy = set
        copy.id = StudyStore.newID()
        copy.source = "copy"
        copy.from = set.title
        copy.createdAt = nil
        data.mySets.append(copy)
        if let p = data.progress[set.id] { data.progress[copy.id] = p }
        upsert(copy)
        return data.mySets.first { $0.id == copy.id } ?? copy
    }

    // MARK: 覚えぐあい

    func record(setID: String, word: String) -> ProgressRec? {
        data.progress[setID]?[word]
    }

    func recordAnswer(setID: String, word: String, ok: Bool) {
        var p = data.progress[setID] ?? [:]
        p[word] = SRS.apply(p[word], ok: ok, today: SRS.dayNumber(), now: Date().timeIntervalSince1970 * 1000)
        data.progress[setID] = p
        data.days[SRS.localDate(), default: 0] += 1
        trimDays()
        save()
    }

    func recordTest(setID: String, ok: Int, total: Int) {
        data.tests.append(TestRecord(setID: setID, at: Date().timeIntervalSince1970 * 1000, ok: ok, total: total))
        if data.tests.count > 200 { data.tests.removeFirst(data.tests.count - 200) }
        save()
    }

    func tests(of setID: String) -> [TestRecord] {
        data.tests.filter { $0.setID == setID }
    }

    func clearRecords() {
        data.progress = [:]
        data.days = [:]
        data.tests = []
        save()
    }

    private func trimDays() {
        if data.days.count > 400 {
            for k in data.days.keys.sorted().prefix(data.days.count - 400) { data.days[k] = nil }
        }
    }

    func stats(of set: WordSet) -> SetStats {
        let p = data.progress[set.id] ?? [:]
        let today = SRS.dayNumber()
        var s = SetStats(total: set.words.count)
        var level = 0.0
        for word in set.words {
            let rec = p[word.w]
            switch SRS.status(rec) {
            case .new: s.new += 1
            case .weak: s.weak += 1
            case .learning: s.learning += 1
            case .mastered: s.mastered += 1
            }
            level += SRS.level(rec)
            if let rec, rec.due <= today { s.due += 1 }
        }
        s.memory = s.total > 0 ? Int((level / Double(s.total) * 100).rounded()) : 0
        return s
    }

    func status(of word: Word, in set: WordSet) -> WordStatus {
        SRS.status(data.progress[set.id]?[word.w])
    }

    /// 今日の復習（due が今日以前の単語）。苦手なものから
    func dueItems() -> [StudyItem] {
        let today = SRS.dayNumber()
        var items: [(item: StudyItem, rec: ProgressRec)] = []
        for set in allSets {
            guard let p = data.progress[set.id] else { continue }
            for word in set.words {
                if let rec = p[word.w], rec.due <= today {
                    items.append((StudyItem(set: set, word: word), rec))
                }
            }
        }
        items.sort { $0.rec.b != $1.rec.b ? $0.rec.b < $1.rec.b : $0.rec.ng > $1.rec.ng }
        return items.map { $0.item }
    }

    var dueCount: Int { dueItems().count }

    func overall() -> Overall {
        var o = Overall()
        for set in allSets {
            guard let p = data.progress[set.id] else { continue }
            for word in set.words {
                guard let rec = p[word.w] else { continue }
                o.learned += 1
                if rec.b >= SRS.masteredBox { o.mastered += 1 }
            }
        }
        let cal = Calendar.current
        var d = Date()
        func answered(_ d: Date) -> Bool { (data.days[SRS.localDate(d)] ?? 0) > 0 }
        if !answered(d) { d = cal.date(byAdding: .day, value: -1, to: d) ?? d }
        while answered(d) {
            o.streak += 1
            guard let prev = cal.date(byAdding: .day, value: -1, to: d) else { break }
            d = prev
        }
        o.today = data.days[SRS.localDate()] ?? 0
        return o
    }

    /// 学習するときの問題の選び方。弱いもの・まだのものを先に、復習の日が来ていないものは後ろへ
    func pickItems(_ set: WordSet, count: Int) -> [StudyItem] {
        let p = data.progress[set.id] ?? [:]
        let today = SRS.dayNumber()
        func score(_ w: Word) -> Int {
            guard let r = p[w.w] else { return 1 }
            return r.b == 0 ? 0 : 2 + r.b
        }
        func wait(_ w: Word) -> Int {
            if let r = p[w.w], r.due > today { return 10 }
            return 0
        }
        let sorted = set.words.shuffled().sorted { wait($0) + score($0) < wait($1) + score($1) }
        let n = count > 0 ? min(count, sorted.count) : sorted.count
        return sorted.prefix(n).shuffled().map { StudyItem(set: set, word: $0) }
    }

    // MARK: 設定

    var prefs: Prefs {
        get { data.prefs }
        set { data.prefs = newValue; save() }
    }

    // MARK: クラウド同期（差し込み口）

    func snapshot() -> RecordsSnapshot {
        RecordsSnapshot(progress: data.progress, days: data.days, tests: data.tests)
    }

    /// オンラインの記録をこの端末のものと合わせる（Web 版 store.mergeRecords と同じ規則）。
    /// 単語は新しく答えたほう、学習した日は多いほう、小テストは足し合わせる。
    /// - Returns: localChanged = この端末の記録が変わった / remoteStale = オンラインの記録に足りないものがある
    @discardableResult
    func merge(remote: RecordsSnapshot?) -> (localChanged: Bool, remoteStale: Bool) {
        var progress = data.progress
        var days = data.days
        var localChanged = false
        let r = remote ?? RecordsSnapshot()
        for (sid, words) in r.progress {
            var p = progress[sid] ?? [:]
            for (w, rec) in words where p[w] == nil || (rec.at ?? 0) > (p[w]?.at ?? 0) {
                p[w] = rec
                localChanged = true
            }
            progress[sid] = p
        }
        for (k, v) in r.days where v > (days[k] ?? 0) {
            days[k] = v
            localChanged = true
        }
        var seen: [String: TestRecord] = [:]
        for t in data.tests { seen["\(t.setID)|\(t.at)"] = t }
        for t in r.tests where seen["\(t.setID)|\(t.at)"] == nil {
            seen["\(t.setID)|\(t.at)"] = t
            localChanged = true
        }
        let tests = Array(seen.values.sorted { $0.at < $1.at }.suffix(200))
        if localChanged {
            data.progress = progress
            data.days = days
            data.tests = tests
            trimDays()
            save()
        }
        let remoteStale = remote == nil || progress != r.progress || days != r.days || tests != r.tests
        return (localChanged, remoteStale)
    }

    /// サインイン中なら、オンラインの記録と合わせて足りないものを送る。同期サービスが未設定なら何もしない
    func syncNow() async {
        guard sync.isSignedIn else { return }
        do {
            let remote = try await sync.loadRecords()
            let r = merge(remote: remote)
            if r.remoteStale { try await sync.saveRecords(snapshot()) }
        } catch {
            // ネットがないときなど。記録は端末に残っているので、次の機会に送り直す
        }
    }
}
