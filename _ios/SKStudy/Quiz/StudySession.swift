import Foundation

/// 1 回の学習（今日の復習・学習・カード・小テスト）の進行
@MainActor
final class StudySession: ObservableObject {
    struct Feedback {
        enum Kind { case correct, wrong, close }
        let kind: Kind
        let given: String
    }

    let title: String
    let mode: SessionMode
    let total: Int

    @Published private(set) var currentItem: StudyItem?
    @Published private(set) var question: Question?
    @Published private(set) var feedback: Feedback?
    @Published private(set) var finished = false
    @Published private(set) var correctCount = 0
    @Published private(set) var firstPassDone = 0
    /// クラスの小テストの、1 問ごとの結果
    @Published private(set) var testResults: [TestResultItem] = []
    let classTest: ClassTestOptions?

    private let store: StudyStore
    private let setID: String?
    private let format: QuizFormat
    private var queue: [(item: StudyItem, retry: Bool)] = []
    private var currentRetry = false

    init(store: StudyStore, config: SessionConfig) {
        self.store = store
        self.mode = config.mode
        self.setID = config.setID
        let prefs = store.prefs
        self.classTest = config.classTest
        self.format = config.classTest?.format ?? prefs.format

        var items: [StudyItem] = []
        var title = "今日の復習"
        if let sid = config.setID, let set = store.set(sid) {
            title = set.title
            if config.mode == .test {
                let n: Int
                if let ct = config.classTest {
                    n = min(ct.count, set.words.count)
                } else {
                    n = prefs.count > 0 ? min(prefs.count, set.words.count) : set.words.count
                }
                items = set.words.shuffled().prefix(n).map { StudyItem(set: set, word: $0) }
            } else {
                items = store.pickItems(set, count: prefs.count)
            }
        } else if config.setID == nil {
            items = Array(store.dueItems().prefix(20)).shuffled()
        }
        self.title = title
        self.total = items.count
        self.queue = items.map { ($0, false) }
        advance()
    }

    /// 最後の問題か（つぎのボタンの文言に使う）
    var isLastQuestion: Bool { queue.isEmpty }
    var isClassTest: Bool { classTest != nil }
    /// いま何問目か（1 から。まちがいの出しなおしは数えない）
    var position: Int { min(firstPassDone + (feedback == nil ? 1 : 0), max(total, 1)) }

    var progressValue: Double {
        total == 0 ? 0 : Double(firstPassDone) / Double(total)
    }

    /// つぎの問題へ
    func advance() {
        feedback = nil
        guard !queue.isEmpty else { finish(); return }
        let next = queue.removeFirst()
        currentItem = next.item
        currentRetry = next.retry
        if mode == .card {
            question = nil
        } else {
            question = QuestionBuilder.make(
                item: next.item,
                format: format,
                retry: next.retry,
                rec: store.record(setID: next.item.set.id, word: next.item.word.w),
                allSets: store.allSets
            )
        }
    }

    private func finish() {
        finished = true
        currentItem = nil
        question = nil
        if mode == .test, classTest == nil, let sid = setID, total > 0 {
            store.recordTest(setID: sid, ok: correctCount, total: total)
        }
    }

    // MARK: 答える

    func submitChoice(_ option: String) {
        guard feedback == nil, let q = question else { return }
        finalize(ok: option == q.answer, given: option)
    }

    func submitText(_ text: String) {
        guard feedback == nil, let q = question else { return }
        let lang = q.reverse ? q.item.set.lang : ""
        let reading = (q.reverse && q.item.set.lang == "zh") ? (q.item.word.r ?? "") : ""
        let result = Grade.grade(text, target: q.answer, lang: lang, reading: reading)
        if result.ok {
            finalize(ok: true, given: text)
        } else if result.close && classTest == nil {
            feedback = Feedback(kind: .close, given: text) // おしい（クラスの小テストでは出さない）。本人が「正解にする」を選べる
        } else {
            finalize(ok: false, given: text)
        }
    }

    /// 「おしい」のとき、正解にするか、まちがいにするか
    func resolveClose(asCorrect: Bool) {
        guard let fb = feedback, fb.kind == .close else { return }
        finalize(ok: asCorrect, given: fb.given)
    }

    func giveUp() {
        guard feedback == nil else { return }
        finalize(ok: false, given: "")
    }

    /// カード: 覚えた / まだ
    func cardAnswer(known: Bool) {
        finalize(ok: known, given: "")
        advance()
    }

    private func finalize(ok: Bool, given: String) {
        guard let item = currentItem else { return }
        if classTest != nil {
            // クラスの小テスト: 覚えぐあいの記録に混ぜない（結果が見えてしまうため）。まちがえても出しなおさない
            if let q = question {
                testResults.append(TestResultItem(
                    w: item.word.w, m: item.word.m, prompt: q.prompt,
                    type: q.type == .write ? "write" : "choice",
                    dir: q.reverse ? "bw" : "fw",
                    given: given, correct: q.answer, ok: ok
                ))
            }
            firstPassDone += 1
            if ok { correctCount += 1 }
            feedback = Feedback(kind: ok ? .correct : .wrong, given: given)
            return
        }
        store.recordAnswer(setID: item.set.id, word: item.word.w, ok: ok)
        if !currentRetry {
            firstPassDone += 1
            if ok { correctCount += 1 }
        }
        // まちがえた単語は、あとでもう一度だけ出す
        if !ok && !currentRetry { queue.append((item, true)) }
        feedback = Feedback(kind: ok ? .correct : .wrong, given: given)
    }
}
