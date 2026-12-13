import Foundation

enum SessionMode: String {
    case learn      // 4 択・書き取り（おまかせ）
    case card       // 単語カード
    case test       // 小テスト
}

struct SessionConfig: Identifiable {
    let id = UUID()
    /// nil = 今日の復習
    let setID: String?
    let mode: SessionMode
    /// クラスの小テストのとき（結果を先生に提出する。覚えぐあいの記録には混ぜない）
    var classTest: ClassTestOptions? = nil
}

enum QuestionType {
    case choice, write
}

struct Question: Identifiable {
    let id = UUID()
    let item: StudyItem
    let type: QuestionType
    /// true = 日本語 → 外国語（外国語を答える）
    let reverse: Bool
    let tier: Int
    let options: [String]
    let answer: String

    /// 問題として出す言葉
    var prompt: String { reverse ? item.word.m : item.word.w }
    /// 外国語が問題に出ているか（読み上げの対象）
    var promptIsForeign: Bool { !reverse }
}

/// 問題の作り方（study/app.js の makeQuestion・choicePool・tierOf と同じ規則）
enum QuestionBuilder {
    static let none = "この中にはない"

    /// 単語の難易度（1〜3）
    static func tier(of rec: ProgressRec?) -> Int {
        guard let rec, rec.b > 0 else { return 1 }
        return rec.b <= 2 ? 2 : 3
    }

    /// 選択肢に使える言葉（同じセット。足りなければ同じ言語のほかのセットから）
    static func choicePool(for item: StudyItem, key: (Word) -> String, others: [WordSet]) -> [String] {
        let correct = key(item.word)
        var seen: Set<String> = [correct]
        func pick(_ words: [Word]) -> [String] {
            words.filter { $0.c == nil }.shuffled().map(key).filter { seen.insert($0).inserted }
        }
        var out = pick(item.set.words)
        if out.count < 4 {
            let same = others.filter {
                $0.id != item.set.id && $0.lang == item.set.lang && ($0.lang != "custom" || $0.langName == item.set.langName)
            }
            out += pick(same.flatMap { $0.words })
        }
        return out
    }

    static func make(item: StudyItem, format: QuizFormat, retry: Bool, rec: ProgressRec?, allSets: [WordSet]) -> Question {
        let tier = retry ? 1 : tier(of: rec)

        // 指定選択肢つき: 決まった選択肢だけで出す
        if let fixed = item.word.c, !fixed.isEmpty {
            return Question(item: item, type: .choice, reverse: false, tier: tier, options: fixed, answer: item.word.m)
        }

        var reverse = Bool.random()
        var type: QuestionType
        switch format {
        case .choice: type = .choice
        case .write: type = .write
        case .auto: type = (tier == 3 && Double.random(in: 0..<1) < 0.7) ? .write : .choice
        }
        // 書き取りは外国語を答えるほうを多めに
        if format == .auto, type == .write, Double.random(in: 0..<1) < 0.75 { reverse = true }
        // 逆にしない単語は、いつも 単語 → 意味 の向き
        if item.word.one == true { reverse = false }

        let key: (Word) -> String
        if reverse {
            key = { $0.w }
        } else {
            key = { $0.m }
        }
        let correct = key(item.word)
        let pool = choicePool(for: item, key: key, others: allSets)
        if type == .choice, pool.count < 3 { type = .write }
        if type == .write {
            return Question(item: item, type: .write, reverse: reverse, tier: tier, options: [], answer: correct)
        }

        // 難易度 2 から「この中にはない」を付ける。4 回に 1 回は正解を選択肢から外す
        let withNone = tier >= 2
        let hideCorrect = withNone && pool.count >= 4 && Double.random(in: 0..<1) < 0.25
        var options = hideCorrect ? Array(pool.prefix(4)).shuffled() : ([correct] + pool.prefix(3)).shuffled()
        if withNone { options.append(none) }
        return Question(item: item, type: .choice, reverse: reverse, tier: tier, options: options, answer: hideCorrect ? none : correct)
    }
}
