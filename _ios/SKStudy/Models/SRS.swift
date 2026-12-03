import Foundation

/// 復習間隔の計算（study/store.js の INTERVALS・recordAnswer と同じ規則）
enum SRS {
    /// 箱ごとの、次に出すまでの日数
    static let intervals = [0, 1, 2, 4, 7, 15, 30]
    /// この箱まで来たら「覚えた」
    static let masteredBox = 3

    /// 端末の日付で数えた日数（1970-01-01 = 0）
    static func dayNumber(_ date: Date = Date()) -> Int {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: date)
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC") ?? .current
        let midnight = utc.date(from: c) ?? date
        return Int((midnight.timeIntervalSince1970 / 86400).rounded(.down))
    }

    /// "2026-10-19" の形の、端末の日付
    static func localDate(_ date: Date = Date()) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar.current
        f.timeZone = Calendar.current.timeZone
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    /// 答えを記録したあとの覚えぐあい。
    /// 正解で箱が 1 つ上がり、まちがえると 0 に戻る。
    /// その日にもう出し終えた単語は、箱 2 までは同じ日の正解でも上がる。箱 2 から先は日をあけないと上がらない。
    static func apply(_ old: ProgressRec?, ok: Bool, today: Int, now: Double) -> ProgressRec {
        var rec = old ?? ProgressRec(b: 0, due: today, ok: 0, ng: 0, at: nil)
        if ok {
            rec.ok += 1
            if old == nil || rec.due <= today || rec.b < 2 {
                rec.b = min(rec.b + 1, intervals.count - 1)
                rec.due = today + intervals[rec.b]
            }
        } else {
            rec.ng += 1
            rec.b = 0
            rec.due = today
        }
        rec.at = now
        return rec
    }

    static func status(_ rec: ProgressRec?) -> WordStatus {
        guard let rec else { return .new }
        if rec.b >= masteredBox { return .mastered }
        return rec.b == 0 && rec.ng > 0 ? .weak : .learning
    }

    /// 単語の記憶度（0〜1）
    static func level(_ rec: ProgressRec?) -> Double {
        guard let rec else { return 0 }
        return Double(min(rec.b, masteredBox)) / Double(masteredBox)
    }
}
