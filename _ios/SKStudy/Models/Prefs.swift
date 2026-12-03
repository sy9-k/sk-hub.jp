import SwiftUI

enum QuizFormat: String, Codable, CaseIterable, Identifiable {
    case auto, choice, write
    var id: String { rawValue }
    var label: String {
        switch self {
        case .auto: return "おまかせ"
        case .choice: return "4 択のみ"
        case .write: return "書き取りのみ"
        }
    }
}

enum ThemeMode: String, Codable, CaseIterable, Identifiable {
    case auto, light, dark
    var id: String { rawValue }
    var label: String {
        switch self {
        case .auto: return "端末に合わせる"
        case .light: return "ライト"
        case .dark: return "ダーク"
        }
    }
    var scheme: ColorScheme? {
        switch self {
        case .auto: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

/// 設定（Web 版の sk_study_prefs・sk_study_speech に相当）
struct Prefs: Codable, Equatable {
    var count = 10                  // 1 回の問題数。0 = ぜんぶ
    var format: QuizFormat = .auto
    var dailyGoal = 20              // 1 日に答える問題の目標
    var theme: ThemeMode = .auto
    var speechRate = 0.5            // 読み上げの速さ（AVSpeechUtterance の rate）
    var autoSpeak = true            // 外国語が出たら自動で読み上げる
    var haptics = true

    init() {}

    init(from decoder: Decoder) throws {
        let k = try decoder.container(keyedBy: CodingKeys.self)
        func val<T: Decodable>(_ key: CodingKeys, _ fallback: T) -> T {
            (try? k.decodeIfPresent(T.self, forKey: key)) ?? fallback
        }
        count = val(.count, 10)
        format = val(.format, QuizFormat.auto)
        dailyGoal = val(.dailyGoal, 20)
        theme = val(.theme, ThemeMode.auto)
        speechRate = val(.speechRate, 0.5)
        autoSpeak = val(.autoSpeak, true)
        haptics = val(.haptics, true)
    }
}

/// 端末に保存するものぜんぶ（Application Support/study.json）
struct StudyData: Codable, Equatable {
    var mySets: [WordSet] = []
    var progress: [String: [String: ProgressRec]] = [:]
    var days: [String: Int] = [:]       // "2026-10-19": 答えた数
    var tests: [TestRecord] = []
    var prefs = Prefs()

    init() {}

    init(from decoder: Decoder) throws {
        let k = try decoder.container(keyedBy: CodingKeys.self)
        func val<T: Decodable>(_ key: CodingKeys, _ fallback: T) -> T {
            (try? k.decodeIfPresent(T.self, forKey: key)) ?? fallback
        }
        mySets = val(.mySets, [])
        progress = val(.progress, [:])
        days = val(.days, [:])
        tests = val(.tests, [])
        prefs = val(.prefs, Prefs())
    }
}
