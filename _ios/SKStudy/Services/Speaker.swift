import AVFoundation
import SwiftUI

/// 読み上げ（端末の音声合成 AVSpeechSynthesizer）
@MainActor
final class Speaker: ObservableObject {
    private let synth = AVSpeechSynthesizer()
    @Published private(set) var isSpeaking = false

    /// lang = "en-US" など。空なら読み上げない
    func speak(_ text: String, lang: String, rate: Double) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !lang.isEmpty else { return }
        // マナーモードでも鳴らす。ほかの音は少し下げる
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
        synth.stopSpeaking(at: .immediate)
        let u = AVSpeechUtterance(string: t)
        u.voice = AVSpeechSynthesisVoice(language: lang)
        u.rate = Float(min(max(Float(rate), AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate))
        synth.speak(u)
    }

    func stop() {
        synth.stopSpeaking(at: .immediate)
    }
}
