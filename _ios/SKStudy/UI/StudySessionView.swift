import SwiftUI

/// 学習画面（フルスクリーン）。4 択・書き取り・単語カード・小テスト
struct StudySessionView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var speaker: Speaker
    @Environment(\.dismiss) private var dismiss
    @StateObject private var session: StudySession

    init(config: SessionConfig, store: StudyStore) {
        _session = StateObject(wrappedValue: StudySession(store: store, config: config))
    }

    var body: some View {
        NavigationStack {
            ZStack {
                SKBackground()
                if session.total == 0 {
                    ContentUnavailableView("出す問題がありません", systemImage: "tray", description: Text("単語を追加してから、もう一度ためしてください。"))
                } else if session.finished {
                    if let options = session.classTest {
                        ClassTestSubmitView(session: session, options: options) { dismiss() }
                    } else {
                        ResultView(session: session) { dismiss() }
                    }
                } else {
                    VStack(spacing: 0) {
                        VStack(spacing: 4) {
                            ProgressView(value: session.progressValue).tint(.skBlue)
                            HStack {
                                Text("\(session.position) / \(session.total)")
                                    .font(.footnote.monospacedDigit()).foregroundStyle(.secondary)
                                Spacer()
                                if session.isClassTest {
                                    Label("テスト中", systemImage: "pencil.and.list.clipboard")
                                        .font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .padding(.horizontal)
                        .padding(.top, 4)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(session.total) 問中 \(session.position) 問目")
                        if session.mode == .card, let item = session.currentItem {
                            FlashcardView(item: item, session: session)
                                .id(item.id)
                        } else if let q = session.question {
                            QuestionView(question: q, session: session)
                                .id(q.id)
                        }
                    }
                }
            }
            .navigationTitle(session.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { speaker.stop(); dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("閉じる")
                }
            }
        }
    }
}

// MARK: - 4 択・書き取り

private struct QuestionView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var speaker: Speaker
    let question: Question
    @ObservedObject var session: StudySession

    @State private var text = ""
    @State private var showHint = false
    @FocusState private var focused: Bool

    var body: some View {
        let fb = session.feedback
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 20) {
                    promptCard
                    if question.type == .choice {
                        VStack(spacing: 12) {
                            ForEach(question.options, id: \.self) { option in
                                choiceButton(option, feedback: fb)
                            }
                        }
                    } else {
                        writeArea(feedback: fb)
                    }
                    if let fb, !session.isClassTest {
                        feedbackPanel(fb).id("feedback")
                    }
                }
                .padding()
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: session.feedback?.kind) { _, kind in
                if kind != nil { withAnimation { proxy.scrollTo("feedback", anchor: .bottom) } }
            }
        }
        .safeAreaInset(edge: .bottom) { bottomBar(fb) }
        .onAppear {
            if question.promptIsForeign { speak(question.item.word.w) }
            if question.type == .write { focused = true }
        }
        .onChange(of: session.feedback?.kind) { _, kind in
            guard kind != nil else { return }
            haptic(kind == .correct)
            // 外国語を答える問題は、答え合わせのあとで読み上げる
            if question.reverse { speak(question.item.word.w) }
        }
    }

    private var promptCard: some View {
        VStack(spacing: 10) {
            Text(question.reverse ? "つぎの意味の単語は？" : "つぎの単語の意味は？")
                .font(.caption).foregroundStyle(.secondary)
            Text(question.prompt)
                .font(.system(size: 34, weight: .bold, design: .rounded))
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.5)
            if !question.reverse, let r = question.item.word.r, !r.isEmpty {
                Text(r).font(.subheadline).foregroundStyle(.secondary)
            }
            if question.promptIsForeign, !question.item.set.speechCode.isEmpty {
                Button { speak(question.item.word.w) } label: {
                    Label("読み上げ", systemImage: "speaker.wave.2.fill").font(.footnote)
                        .padding(.horizontal, 14).padding(.vertical, 8)
                        .skGlassCapsule()
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 28).padding(.horizontal, 16)
        .skGlass(cornerRadius: 28)
    }

    private func choiceButton(_ option: String, feedback fb: StudySession.Feedback?) -> some View {
        let answered = fb != nil
        let reveal = answered && !session.isClassTest      // クラスの小テストでは、正誤を見せない
        let isAnswer = option == question.answer
        let isGiven = fb?.given == option
        var fill: Color = Color(.secondarySystemGroupedBackground)
        if reveal {
            if isAnswer { fill = Color.green.opacity(0.28) }
            else if isGiven { fill = Color.red.opacity(0.28) }
        } else if answered && isGiven {
            fill = Color.accentColor.opacity(0.22)
        }
        return Button {
            session.submitChoice(option)
        } label: {
            HStack {
                Text(option).font(.body).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if reveal && isAnswer { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
                else if reveal && isGiven { Image(systemName: "xmark.circle.fill").foregroundStyle(.red) }
                else if answered && isGiven { Image(systemName: "circle.inset.filled").foregroundStyle(Color.accentColor) }
            }
            .foregroundStyle(.primary)
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .background(fill, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(answered)
        .accessibilityLabel(option)
        .accessibilityValue(reveal ? (isAnswer ? "正解" : (isGiven ? "まちがい" : "")) : (answered && isGiven ? "選択ずみ" : ""))
    }

    @ViewBuilder
    private func writeArea(feedback fb: StudySession.Feedback?) -> some View {
        VStack(spacing: 12) {
            TextField("答えを入力", text: $text)
                .textFieldStyle(.roundedBorder)
                .font(.title3)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.done)
                .focused($focused)
                .disabled(fb != nil)
                .onSubmit { if fb == nil { session.submitText(text) } }
            if showHint, fb == nil {
                Text(Grade.hint(question.answer)).font(.title3.monospaced()).foregroundStyle(.secondary)
            }
        }
    }

    /// 画面の下に固定するボタン。答えを書く画面でも、答えたあとでも、いつも親指の届くところにある
    @ViewBuilder
    private func bottomBar(_ fb: StudySession.Feedback?) -> some View {
        if fb == nil && question.type == .choice {
            EmptyView()
        } else {
            actionBar(fb)
        }
    }

    private func actionBar(_ fb: StudySession.Feedback?) -> some View {
        VStack(spacing: 10) {
            if let fb {
                if fb.kind == .close {
                    HStack(spacing: 10) {
                        Button("まちがいにする") { session.resolveClose(asCorrect: false) }.skSecondaryButton()
                        Button("正解にする") { session.resolveClose(asCorrect: true) }.skProminentButton()
                    }
                } else {
                    Button { session.advance() } label: {
                        Text(session.isLastQuestion ? (session.isClassTest ? "見なおして提出へ" : "結果を見る") : "つぎへ")
                            .frame(maxWidth: .infinity)
                    }
                    .skProminentButton()
                }
            } else if question.type == .write {
                HStack(spacing: 10) {
                    Button("ヒント") { showHint = true }.skSecondaryButton().disabled(showHint)
                    Button("わからない") { session.giveUp() }.skSecondaryButton()
                    Button("答える") { session.submitText(text) }
                        .skProminentButton()
                        .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .controlSize(.large)
        .padding(.horizontal)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .background(.bar)
    }

    @ViewBuilder
    private func feedbackPanel(_ fb: StudySession.Feedback) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            switch fb.kind {
            case .correct:
                Label("正解！", systemImage: "checkmark.circle.fill").font(.headline).foregroundStyle(.green)
            case .wrong:
                Label("ざんねん", systemImage: "xmark.circle.fill").font(.headline).foregroundStyle(.red)
            case .close:
                Label("おしい！ あと 1 文字ちがいます", systemImage: "exclamationmark.circle.fill").font(.headline).foregroundStyle(.orange)
            }
            if fb.kind != .correct {
                Text("正解: \(question.answer == QuestionBuilder.none ? QuestionBuilder.none : question.answer)").font(.body.bold())
            }
            let w = question.item.word
            if !question.reverse || fb.kind != .close {
                Text("\(w.w) = \(w.m)").font(.subheadline).foregroundStyle(.secondary)
            }
            if let ex = w.ex, !ex.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text(ex).font(.subheadline)
                    if let exm = w.exm, !exm.isEmpty { Text(exm).font(.footnote).foregroundStyle(.secondary) }
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .skGlass(cornerRadius: 24)
    }

    private func speak(_ s: String) {
        guard store.prefs.autoSpeak else { return }
        speaker.speak(s, lang: question.item.set.speechCode, rate: store.prefs.speechRate)
    }

    private func haptic(_ ok: Bool) {
        guard store.prefs.haptics else { return }
        UINotificationFeedbackGenerator().notificationOccurred(ok ? .success : .error)
    }
}

// MARK: - 単語カード

private struct FlashcardView: View {
    @EnvironmentObject var store: StudyStore
    @EnvironmentObject var speaker: Speaker
    let item: StudyItem
    @ObservedObject var session: StudySession
    @State private var flipped = false

    var body: some View {
        VStack(spacing: 20) {
            Spacer(minLength: 0)
            ZStack {
                face(front: true).opacity(flipped ? 0 : 1)
                face(front: false)
                    .opacity(flipped ? 1 : 0)
                    .rotation3DEffect(.degrees(180), axis: (x: 0, y: 1, z: 0))
            }
            .rotation3DEffect(.degrees(flipped ? 180 : 0), axis: (x: 0, y: 1, z: 0))
            .onTapGesture { withAnimation(.easeInOut(duration: 0.35)) { flipped.toggle() } }
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("タップで表と裏を切りかえます")
            Text(flipped ? "覚えましたか？" : "タップして答えを見る")
                .font(.footnote).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            HStack(spacing: 12) {
                Button { session.cardAnswer(known: false) } label: {
                    Label("まだ", systemImage: "arrow.counterclockwise").frame(maxWidth: .infinity)
                }
                .skSecondaryButton()
                Button { session.cardAnswer(known: true) } label: {
                    Label("覚えた", systemImage: "checkmark").frame(maxWidth: .infinity)
                }
                .skProminentButton()
            }
            .controlSize(.large)
            .disabled(!flipped)
            .opacity(flipped ? 1 : 0.4)
        }
        .padding()
        .onAppear {
            if store.prefs.autoSpeak {
                speaker.speak(item.word.w, lang: item.set.speechCode, rate: store.prefs.speechRate)
            }
        }
    }

    private func face(front: Bool) -> some View {
        VStack(spacing: 12) {
            if front {
                Text(item.word.w).font(.system(size: 40, weight: .bold, design: .rounded))
                    .multilineTextAlignment(.center).minimumScaleFactor(0.5)
                if let r = item.word.r, !r.isEmpty { Text(r).font(.title3).foregroundStyle(.secondary) }
                if !item.set.speechCode.isEmpty {
                    Button {
                        speaker.speak(item.word.w, lang: item.set.speechCode, rate: store.prefs.speechRate)
                    } label: {
                        Image(systemName: "speaker.wave.2.fill").font(.title3).padding(12).skGlassCapsule()
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("読み上げ")
                }
            } else {
                Text(item.word.m).font(.system(size: 30, weight: .bold, design: .rounded))
                    .multilineTextAlignment(.center).minimumScaleFactor(0.5)
                if let ex = item.word.ex, !ex.isEmpty {
                    Divider().padding(.vertical, 4)
                    Text(ex).font(.body).multilineTextAlignment(.center)
                    if let exm = item.word.exm, !exm.isEmpty {
                        Text(exm).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: 320)
        .padding(24)
        .skGlass(cornerRadius: 32)
    }
}

// MARK: - 結果

private struct ResultView: View {
    @ObservedObject var session: StudySession
    let onClose: () -> Void

    var body: some View {
        let pct = session.total > 0 ? Double(session.correctCount) / Double(session.total) : 0
        VStack(spacing: 24) {
            Spacer()
            ZStack {
                RingView(value: pct, lineWidth: 16, color: pct >= 0.8 ? .green : .skBlue)
                VStack(spacing: 2) {
                    Text("\(session.correctCount) / \(session.total)")
                        .font(.system(size: 38, weight: .bold, design: .rounded))
                    Text("正解").font(.caption).foregroundStyle(.secondary)
                }
            }
            .frame(width: 180, height: 180)
            Text(message(pct)).font(.title3.bold())
            Spacer()
            Button(action: onClose) {
                Text("おわる").frame(maxWidth: .infinity)
            }
            .skProminentButton()
            .controlSize(.large)
        }
        .padding()
    }

    private func message(_ pct: Double) -> String {
        if pct >= 0.9 { return "すばらしい！" }
        if pct >= 0.6 { return "いい調子です" }
        return "まちがえた単語は、また出てきます"
    }
}
