import Foundation

/// 書き取りの採点（study/grade.js と同じ規則）
///  ・答えに「/」「・」「、」があれば、どれか 1 つが合っていれば正解（例: 見る・見える）
///  ・かっこの中（説明）はなくてもよい
///  ・大文字と小文字、全角と半角、前後の空白、最後の「.」「?」などは区別しない
///  ・英語: 動詞の「to」、名詞の「a / an / the」はあってもなくてもよい
///  ・中国語: 漢字のほかにピンインでも答えられる
///  ・1 文字だけちがうときは「おしい」
enum Grade {
    struct Result: Equatable {
        var ok: Bool
        var close: Bool
    }

    static func normalize(_ s: String) -> String {
        var v = s.precomposedStringWithCompatibilityMapping.lowercased()
        for q in ["’", "‘", "`", "´"] { v = v.replacingOccurrences(of: q, with: "'") }
        v = v.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        v = v.trimmingCharacters(in: .whitespacesAndNewlines)
        v = v.replacingOccurrences(of: "[.!?。！？、,，…~〜]+$", with: "", options: .regularExpression)
        return v.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 比べるときは空白と「'」「-」をなくす
    private static func squash(_ s: String) -> String {
        s.replacingOccurrences(of: "[\\s'\\-‐]", with: "", options: .regularExpression)
    }

    private static func stripParens(_ s: String) -> String {
        s.replacingOccurrences(of: "[（(][^）)]*[）)]", with: "", options: .regularExpression)
    }

    static func alternatives(_ answer: String) -> [String] {
        let seps = CharacterSet(charactersIn: "/／;；・、,，")
        let parts = answer.components(separatedBy: seps)
        var out: [String] = []
        var seen = Set<String>()
        for s in [answer] + parts {
            let plain = stripParens(s)
            if !normalize(s).isEmpty, seen.insert(s).inserted { out.append(s) }
            if !normalize(plain).isEmpty, seen.insert(plain).inserted { out.append(plain) }
        }
        return out
    }

    private static func key(_ s: String, lang: String) -> String {
        var v = normalize(s)
        if lang == "en" {
            v = v.replacingOccurrences(of: "^(to|a|an|the) ", with: "", options: .regularExpression)
        }
        return squash(v)
    }

    private static func pinyinKey(_ s: String) -> String {
        var v = normalize(s).decomposedStringWithCanonicalMapping
        v = v.replacingOccurrences(of: "[\\u0300-\\u036F]", with: "", options: .regularExpression)
        v = v.replacingOccurrences(of: "[1-5]", with: "", options: .regularExpression)
        v = v.replacingOccurrences(of: "v", with: "u")
        return squash(v)
    }

    /// 編集距離（2 以上はまとめて 2 を返す）
    private static func distance(_ a: String, _ b: String) -> Int {
        let a = Array(a), b = Array(b)
        if abs(a.count - b.count) > 1 { return 2 }
        var prev = Array(0...b.count)
        if a.isEmpty { return b.count }
        for i in 1...a.count {
            var diag = prev[0]
            prev[0] = i
            if b.isEmpty { continue }
            for j in 1...b.count {
                let tmp = prev[j]
                prev[j] = min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] == b[j - 1] ? 0 : 1))
                diag = tmp
            }
        }
        return prev[b.count]
    }

    /// 書き取りの採点。target = 正解、lang = 答える言語（en など）、reading = ピンイン（中国語で外国語を答えるときだけ）
    static func grade(_ input: String, target: String, lang: String = "", reading: String = "") -> Result {
        let typed = key(input, lang: lang)
        if typed.isEmpty { return Result(ok: false, close: false) }
        let keys = alternatives(target).map { key($0, lang: lang) }.filter { !$0.isEmpty }
        if keys.contains(typed) { return Result(ok: true, close: false) }
        if !reading.isEmpty {
            let py = pinyinKey(input)
            if !py.isEmpty, alternatives(reading).contains(where: { pinyinKey($0) == py }) {
                return Result(ok: true, close: false)
            }
        }
        let close = keys.contains { $0.count >= 4 && distance(typed, $0) == 1 }
        return Result(ok: false, close: close)
    }

    /// ヒント（最初の 1 文字と、残りの文字数）
    static func hint(_ target: String) -> String {
        let first = alternatives(target).first ?? ""
        let plain = stripParens(first).trimmingCharacters(in: .whitespaces)
        let chars = Array(plain)
        if chars.count <= 1 { return "＿" }
        return String(chars[0]) + chars.dropFirst().map { $0 == " " ? " " : "＿" }.joined()
    }
}
