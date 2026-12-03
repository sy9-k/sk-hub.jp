import XCTest
@testable import SKStudy

final class SRSTests: XCTestCase {
    func testFirstCorrectGoesToBox1() {
        let r = SRS.apply(nil, ok: true, today: 100, now: 0)
        XCTAssertEqual(r.b, 1)
        XCTAssertEqual(r.due, 101)
        XCTAssertEqual(r.ok, 1)
    }

    func testWrongResetsBox() {
        var r = SRS.apply(nil, ok: true, today: 100, now: 0)
        r = SRS.apply(r, ok: true, today: 101, now: 0)
        XCTAssertEqual(r.b, 2)
        r = SRS.apply(r, ok: false, today: 103, now: 0)
        XCTAssertEqual(r.b, 0)
        XCTAssertEqual(r.due, 103)
        XCTAssertEqual(r.ng, 1)
    }

    func testSameDayDoesNotRaiseBeyondBox2() {
        var r = SRS.apply(nil, ok: true, today: 100, now: 0)   // b1 due 101
        r = SRS.apply(r, ok: true, today: 100, now: 0)         // b<2 なので同じ日でも上がる → b2 due 102
        XCTAssertEqual(r.b, 2)
        r = SRS.apply(r, ok: true, today: 100, now: 0)         // 箱 2 から先は日をあけないと上がらない
        XCTAssertEqual(r.b, 2)
        r = SRS.apply(r, ok: true, today: 102, now: 0)
        XCTAssertEqual(r.b, 3)
        XCTAssertEqual(r.due, 106)
    }

    func testStatus() {
        XCTAssertEqual(SRS.status(nil), .new)
        XCTAssertEqual(SRS.status(ProgressRec(b: 0, due: 0, ok: 0, ng: 1)), .weak)
        XCTAssertEqual(SRS.status(ProgressRec(b: 1, due: 0, ok: 1, ng: 0)), .learning)
        XCTAssertEqual(SRS.status(ProgressRec(b: 3, due: 0, ok: 3, ng: 0)), .mastered)
    }

    func testDayNumberIncrementsByOne() {
        let d = Date()
        let next = Calendar.current.date(byAdding: .day, value: 1, to: d)!
        XCTAssertEqual(SRS.dayNumber(next), SRS.dayNumber(d) + 1)
    }
}

final class GradeTests: XCTestCase {
    func testAlternativesAndParens() {
        XCTAssertTrue(Grade.grade("見る", target: "見る・見える").ok)
        XCTAssertTrue(Grade.grade("遅い", target: "遅い（速さが）").ok)
    }

    func testNormalization() {
        XCTAssertTrue(Grade.grade("  GO. ", target: "go", lang: "en").ok)
        XCTAssertTrue(Grade.grade("ｇｏ", target: "go", lang: "en").ok)
    }

    func testEnglishArticles() {
        XCTAssertTrue(Grade.grade("eat", target: "to eat", lang: "en").ok)
        XCTAssertTrue(Grade.grade("apple", target: "an apple", lang: "en").ok)
    }

    func testCloseIsNotOk() {
        let r = Grade.grade("speek", target: "speak", lang: "en")
        XCTAssertFalse(r.ok)
        XCTAssertTrue(r.close)
        let far = Grade.grade("xyz", target: "speak", lang: "en")
        XCTAssertFalse(far.ok)
        XCTAssertFalse(far.close)
    }

    func testPinyin() {
        XCTAssertTrue(Grade.grade("ni3 hao3", target: "你好", lang: "zh", reading: "nǐ hǎo").ok)
        XCTAssertTrue(Grade.grade("你好", target: "你好", lang: "zh", reading: "nǐ hǎo").ok)
    }

    func testEmptyIsNotOk() {
        XCTAssertFalse(Grade.grade("", target: "go").ok)
    }

    func testHint() {
        XCTAssertEqual(Grade.hint("apple"), "a＿＿＿＿")
    }
}

@MainActor
final class StoreTests: XCTestCase {
    private func makeSet() -> WordSet {
        WordSet(id: "s1", title: "テスト", lang: "en", words: [
            Word(w: "go", m: "行く"), Word(w: "come", m: "来る"),
            Word(w: "eat", m: "食べる"), Word(w: "drink", m: "飲む"), Word(w: "see", m: "見る")
        ], source: "sk")
    }

    func testRecordAnswerAndStats() {
        let store = StudyStore(fileURL: nil, skSets: [makeSet()])
        XCTAssertEqual(store.stats(of: store.skSets[0]).new, 5)
        store.recordAnswer(setID: "s1", word: "go", ok: true)
        store.recordAnswer(setID: "s1", word: "come", ok: false)
        let s = store.stats(of: store.skSets[0])
        XCTAssertEqual(s.new, 3)
        XCTAssertEqual(s.learning, 1)
        XCTAssertEqual(s.weak, 1)
        XCTAssertEqual(store.overall().today, 2)
        XCTAssertEqual(store.overall().streak, 1)
    }

    func testDueItemsOnlyIncludesAnsweredWordsDueToday() {
        let store = StudyStore(fileURL: nil, skSets: [makeSet()])
        store.recordAnswer(setID: "s1", word: "come", ok: false) // 間違い → 今日が復習日
        store.recordAnswer(setID: "s1", word: "go", ok: true)    // 正解 → 明日以降
        XCTAssertEqual(store.dueItems().map { $0.word.w }, ["come"])
    }

    func testCopyToMineKeepsProgress() {
        let store = StudyStore(fileURL: nil, skSets: [makeSet()])
        store.recordAnswer(setID: "s1", word: "go", ok: true)
        let copy = store.copyToMine(store.skSets[0])
        XCTAssertNotEqual(copy.id, "s1")
        XCTAssertEqual(store.mySets.count, 1)
        XCTAssertNotNil(store.record(setID: copy.id, word: "go"))
    }

    func testUpsertCleansWords() {
        let store = StudyStore(fileURL: nil)
        let set = WordSet(id: "my-1", title: "  題  ", lang: "en", words: [
            Word(w: " a ", m: " あ "), Word(w: "", m: "空"), Word(w: "b", m: "")
        ], source: "mine")
        store.upsert(set)
        XCTAssertEqual(store.mySets[0].title, "題")
        XCTAssertEqual(store.mySets[0].words.map { $0.w }, ["a"])
    }

    func testPersistenceRoundTrip() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("study-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let a = StudyStore(fileURL: url, skSets: [makeSet()])
        a.recordAnswer(setID: "s1", word: "go", ok: true)
        a.prefs.count = 20
        let b = StudyStore(fileURL: url, skSets: [makeSet()])
        XCTAssertNotNil(b.record(setID: "s1", word: "go"))
        XCTAssertEqual(b.prefs.count, 20)
    }

    func testMergeTakesNewerAnswerAndMoreDays() {
        let store = StudyStore(fileURL: nil, skSets: [makeSet()])
        store.recordAnswer(setID: "s1", word: "go", ok: true)
        let localAt = store.record(setID: "s1", word: "go")!.at ?? 0
        var remote = RecordsSnapshot()
        remote.progress["s1"] = [
            "go": ProgressRec(b: 5, due: 999, ok: 9, ng: 0, at: localAt + 1000),
            "eat": ProgressRec(b: 2, due: 5, ok: 2, ng: 0, at: 1)
        ]
        remote.days[SRS.localDate()] = 50
        let r = store.merge(remote: remote)
        XCTAssertTrue(r.localChanged)
        XCTAssertEqual(store.record(setID: "s1", word: "go")?.b, 5)
        XCTAssertNotNil(store.record(setID: "s1", word: "eat"))
        XCTAssertEqual(store.overall().today, 50)
        // 合わせたあとは、同じものをもう一度合わせても変わらない
        XCTAssertFalse(store.merge(remote: store.snapshot()).localChanged)
    }

    func testBundledSetsDecode() {
        let store = StudyStore(fileURL: nil)
        store.loadSkSets()
        XCTAssertNil(store.loadError)
        XCTAssertFalse(store.skSets.isEmpty)
        XCTAssertTrue(store.skSets.allSatisfy { !$0.words.isEmpty })
    }
}

@MainActor
final class QuizTests: XCTestCase {
    private func makeSet() -> WordSet {
        WordSet(id: "s1", title: "テスト", lang: "en", words: (1...8).map { Word(w: "w\($0)", m: "意味\($0)") }, source: "sk")
    }

    func testChoiceQuestionContainsAnswerOrNone() {
        let set = makeSet()
        for _ in 0..<50 {
            let item = StudyItem(set: set, word: set.words[0])
            let q = QuestionBuilder.make(item: item, format: .choice, retry: false, rec: ProgressRec(b: 3, due: 0, ok: 3, ng: 0), allSets: [set])
            XCTAssertEqual(q.type, .choice)
            XCTAssertTrue(q.options.contains(q.answer))
            XCTAssertEqual(Set(q.options).count, q.options.count)
        }
    }

    func testSessionFinishesAndRetriesWrongAnswerOnce() {
        let store = StudyStore(fileURL: nil, skSets: [makeSet()])
        store.prefs.count = 2
        store.prefs.format = .choice
        let session = StudySession(store: store, config: SessionConfig(setID: "s1", mode: .learn))
        XCTAssertEqual(session.total, 2)
        // 1 問目: わざとまちがえる → 最後にもう一度出る
        session.submitChoice("__wrong__")
        XCTAssertEqual(session.feedback?.kind, .wrong)
        session.advance()
        // 2 問目: 正解
        session.submitChoice(session.question!.answer)
        session.advance()
        // 再出題: 正解
        XCTAssertFalse(session.finished)
        session.submitChoice(session.question!.answer)
        session.advance()
        XCTAssertTrue(session.finished)
        XCTAssertEqual(session.correctCount, 1)
    }
}
