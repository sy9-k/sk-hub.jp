import Foundation

// Web 版 SK Study（study/store.js）と同じ形のデータ。
// 項目名（w, m, r, ex, exm …）は Web 版に合わせてあるので、sets.json はそのまま読める。

struct Word: Codable, Identifiable, Equatable {
    var w: String          // 単語（外国語）
    var m: String          // 意味（日本語）
    var r: String?         // 読み・発音（任意）
    var ex: String?        // 例文
    var exm: String?       // 例文の意味
    var c: [String]?       // 指定選択肢つきの問題（決まった選択肢だけで出す）
    var one: Bool?         // 逆向き（日本語 → 外国語）にしない

    var id: String { w }

    init(w: String, m: String, r: String? = nil, ex: String? = nil, exm: String? = nil, c: [String]? = nil, one: Bool? = nil) {
        self.w = w; self.m = m; self.r = r; self.ex = ex; self.exm = exm; self.c = c; self.one = one
    }

    init(from decoder: Decoder) throws {
        let k = try decoder.container(keyedBy: CodingKeys.self)
        w = try k.decode(String.self, forKey: .w)
        m = try k.decode(String.self, forKey: .m)
        r = try? k.decodeIfPresent(String.self, forKey: .r)
        ex = try? k.decodeIfPresent(String.self, forKey: .ex)
        exm = try? k.decodeIfPresent(String.self, forKey: .exm)
        c = try? k.decodeIfPresent([String].self, forKey: .c)
        if let b = try? k.decodeIfPresent(Bool.self, forKey: .one) {
            one = b
        } else if let n = try? k.decodeIfPresent(Int.self, forKey: .one) {
            one = n != 0
        } else {
            one = nil
        }
    }
}

struct WordSet: Codable, Identifiable, Equatable {
    var id: String
    var title: String
    var lang: String            // en / ko / zh / custom
    var langName: String?       // custom のときの言語の名前
    var speech: String?         // custom のときの読み上げの言語（例: fr-FR）
    var description: String?
    var level: String?
    var words: [Word]
    var source: String?         // sk / mine / copy
    var from: String?
    var createdAt: Double?
    var updatedAt: Double?

    var isMine: Bool { source == "mine" || source == "copy" }

    /// 画面に出す言語の名前
    var langDisplayName: String {
        switch lang {
        case "en": return "英語"
        case "ko": return "韓国語"
        case "zh": return "中国語"
        default:
            let n = (langName ?? "").trimmingCharacters(in: .whitespaces)
            return n.isEmpty ? "その他" : n
        }
    }

    /// 読み上げの言語。空なら読み上げない
    var speechCode: String {
        switch lang {
        case "en": return "en-US"
        case "ko": return "ko-KR"
        case "zh": return "zh-CN"
        default: return speech ?? ""
        }
    }

    /// バッジに出す短い名前
    var langBadge: String {
        switch lang {
        case "en": return "EN"
        case "ko": return "KO"
        case "zh": return "ZH"
        default: return String(langDisplayName.prefix(2))
        }
    }
}

/// 単語ごとの覚えぐあい（Web 版の sk_study_progress の 1 単語分）
struct ProgressRec: Codable, Equatable {
    var b: Int          // 箱（0〜6）
    var due: Int        // 次に出す日（SRS.dayNumber の日数）
    var ok: Int
    var ng: Int
    var at: Double?     // 最後に答えた時刻（ミリ秒）
}

struct TestRecord: Codable, Equatable {
    var setID: String
    var at: Double
    var ok: Int
    var total: Int
}

enum WordStatus {
    case new, weak, learning, mastered
}

struct StudyItem: Identifiable {
    let set: WordSet
    let word: Word
    var id: String { self.set.id + "|" + word.w }
}

struct SetStats {
    var total = 0
    var new = 0
    var weak = 0
    var learning = 0
    var mastered = 0
    var due = 0
    var memory = 0      // 記憶度（%）
    var started: Int { total - new }
}

struct Overall {
    var mastered = 0
    var learned = 0
    var streak = 0
    var today = 0
}
