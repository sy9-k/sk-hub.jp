import Foundation

// クラス・課題・提出・採点（Web 版 study/cloud.js・classroom.js と同じ Firestore の形）

/// 自分が入っているクラス
struct ClassRef: Identifiable, Hashable {
    let id: String              // クラスの ID
    var name: String
    var teacherName: String = ""
    var viaOrg: Bool            // true = 学校の名簿（組織モデル）で入っている
}

struct ClassNotice: Identifiable, Equatable {
    let id: String
    var title: String
    var body: String
    var pinned: Bool
    var createdAt: Date?
}

enum AssignmentKind: String {
    case words      // 単語帳（学習の進み具合を送る）
    case wordtest   // 単語の小テスト（1 回だけ提出）
    case print      // プリント・試験（Web 版で開く）
}

struct Assignment: Identifiable, Equatable {
    let id: String
    var kind: AssignmentKind
    var title: String
    var due: Date?
    var published: Bool
    var resultsOpen: Bool
    var set: WordSet?
    var testCount: Int
    var testFormat: QuizFormat
    var isExam: Bool
    var createdAt: Date?

    /// 画面に出す種類の名前
    var kindName: String {
        switch kind {
        case .words: return "単語帳"
        case .wordtest: return "小テスト"
        case .print: return isExam ? "試験" : "プリント"
        }
    }

    var kindIcon: String {
        switch kind {
        case .words: return "books.vertical"
        case .wordtest: return "checklist"
        case .print: return isExam ? "timer" : "doc.text"
        }
    }
}

struct SubmissionScore: Equatable {
    var ok: Int
    var total: Int
    var pct: Int
}

struct Submission: Equatable {
    var score: SubmissionScore
    var dataJSON: String
    var submittedAt: Date?

    /// 小テストの、1 問ごとの答え
    var testItems: [TestResultItem] {
        guard let raw = dataJSON.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let items = obj["items"] as? [[String: Any]] else { return [] }
        return items.map {
            TestResultItem(
                w: $0["w"] as? String ?? "",
                m: $0["m"] as? String ?? "",
                prompt: $0["prompt"] as? String ?? "",
                type: $0["type"] as? String ?? "",
                dir: $0["dir"] as? String ?? "",
                given: $0["given"] as? String ?? "",
                correct: $0["correct"] as? String ?? "",
                ok: $0["ok"] as? Bool ?? false
            )
        }
    }
}

struct TeacherGrade: Equatable {
    var ok: Int
    var total: Int
    var pct: Int
    var note: String
}

/// 小テストの 1 問の結果（Web 版が送る items の 1 件と同じ項目名）
struct TestResultItem: Equatable {
    var w: String
    var m: String
    var prompt: String
    var type: String        // choice / write
    var dir: String         // fw = 外国語 → 日本語 / bw = 日本語 → 外国語
    var given: String
    var correct: String
    var ok: Bool

    var json: [String: Any] {
        ["w": w, "m": m, "prompt": prompt, "type": type, "dir": dir, "given": given, "correct": correct, "ok": ok]
    }
}

/// 専用コードを調べた結果
enum JoinInfo {
    /// 学校の名簿のユーザー用のコード
    case org(code: String, schoolId: String, personId: String, role: String, personName: String, schoolName: String)
    /// クラスの生徒プロファイル用のコード
    case profile(code: String, classId: String, profileId: String, profileName: String, className: String, teacherName: String)

    var personName: String {
        switch self {
        case .org(_, _, _, _, let name, _): return name
        case .profile(_, _, _, let name, _, _): return name
        }
    }

    /// 参加する先の名前（学校・クラス）
    var targetName: String {
        switch self {
        case .org(_, _, _, _, _, let school): return school
        case .profile(_, _, _, _, let cls, _): return cls
        }
    }
}

/// 小テスト（クラスの課題）を始めるときの設定
struct ClassTestOptions {
    let count: Int
    let format: QuizFormat
    /// 提出する。成功したら true
    let submit: @MainActor ([TestResultItem]) async -> Bool
}
