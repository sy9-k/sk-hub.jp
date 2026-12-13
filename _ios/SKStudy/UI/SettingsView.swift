import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var speaker: Speaker
    @EnvironmentObject var account: AccountService
    @State private var confirmReset = false

    var body: some View {
        NavigationStack {
            Form {
                Section("学習") {
                    Picker("1 回の問題数", selection: $store.prefs.count) {
                        ForEach([5, 10, 20, 30, 0], id: \.self) { Text($0 == 0 ? "ぜんぶ" : "\($0) 問").tag($0) }
                    }
                    Picker("問題の形式", selection: $store.prefs.format) {
                        ForEach(QuizFormat.allCases) { Text($0.label).tag($0) }
                    }
                    Stepper("1 日の目標 \(store.prefs.dailyGoal) 問", value: $store.prefs.dailyGoal, in: 5...200, step: 5)
                }

                Section("読み上げ") {
                    Toggle("外国語を自動で読み上げる", isOn: $store.prefs.autoSpeak)
                    VStack(alignment: .leading) {
                        Text("速さ")
                        Slider(value: $store.prefs.speechRate, in: 0.3...0.6) {
                            Text("速さ")
                        } minimumValueLabel: {
                            Text("遅い").font(.caption)
                        } maximumValueLabel: {
                            Text("速い").font(.caption)
                        }
                    }
                    Button("ためしに聞く") {
                        speaker.speak("Hello, welcome to SK Study.", lang: "en-US", rate: store.prefs.speechRate)
                    }
                }

                Section("表示") {
                    Picker("外観", selection: $store.prefs.theme) {
                        ForEach(ThemeMode.allCases) { Text($0.label).tag($0) }
                    }
                    Toggle("触覚フィードバック", isOn: $store.prefs.haptics)
                }

                Section("アカウント") {
                    NavigationLink {
                        AccountView()
                    } label: {
                        LabeledContent("SK Hub Systems") {
                            Text(account.accountSummary).foregroundStyle(.secondary)
                        }
                    }
                }

                Section("データ") {
                    Button("学習の記録をリセット", role: .destructive) { confirmReset = true }
                }

                Section("このアプリについて") {
                    LabeledContent("バージョン", value: Self.version)
                    Link("Web 版 SK Study を開く", destination: URL(string: "https://sk-hub.jp/study/")!)
                }
            }
            .navigationTitle("設定")
            .profileSwitcher()
            .confirmationDialog("学習の記録をリセットしますか？", isPresented: $confirmReset, titleVisibility: .visible) {
                Button("リセット", role: .destructive) { store.clearRecords() }
                Button("キャンセル", role: .cancel) {}
            } message: {
                Text("覚えぐあい・続けた日数・小テストの記録が消えます。マイ単語帳は消えません。")
            }
        }
    }

    private static var version: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "-"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "-"
        return "\(v) (\(b))"
    }
}
