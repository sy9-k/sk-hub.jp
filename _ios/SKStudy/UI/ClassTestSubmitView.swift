import SwiftUI

/// クラスの小テストが終わったあとの画面。答えを見なおして、先生に提出する（1 回だけ）
struct ClassTestSubmitView: View {
    @ObservedObject var session: StudySession
    let options: ClassTestOptions
    let close: () -> Void

    @State private var submitting = false
    @State private var submitted = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    VStack(spacing: 6) {
                        Image(systemName: submitted ? "checkmark.circle.fill" : "paperplane.circle.fill")
                            .font(.system(size: 52))
                            .foregroundStyle(submitted ? Color.green : Color.skBlue)
                        Text(submitted ? "先生に提出しました" : "答えを確かめて、提出します")
                            .font(.title3.bold())
                        Text(submitted
                             ? "結果は、先生が返却すると、クラスの画面で見られます。"
                             : "提出は 1 回だけです。まちがいがないか、見なおしてください。")
                            .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)

                    if !submitted {
                        VStack(spacing: 0) {
                            ForEach(Array(session.testResults.enumerated()), id: \.offset) { i, r in
                                HStack(alignment: .top, spacing: 10) {
                                    Text("\(i + 1)").font(.caption).foregroundStyle(.secondary).frame(width: 22, alignment: .trailing)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(r.prompt)
                                        Text(r.given.isEmpty ? "（答えなし）" : r.given)
                                            .font(.subheadline)
                                            .foregroundStyle(r.given.isEmpty ? Color.secondary : Color.skBlue)
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.vertical, 8)
                                Divider()
                            }
                        }
                        .padding(.horizontal)
                        .skGlass(cornerRadius: 16)
                    }

                    if failed {
                        Text("先生に送れませんでした。ネットワークを確かめて、もう一度お試しください。")
                            .font(.footnote).foregroundStyle(.red)
                    }
                }
                .padding()
            }

            VStack(spacing: 10) {
                if submitted {
                    Button("閉じる") { close() }.skProminentButton()
                } else {
                    Button {
                        Task { await send() }
                    } label: {
                        if submitting { ProgressView() } else { Text("提出する") }
                    }
                    .skProminentButton()
                    .disabled(submitting)
                    Button("あとで（提出しないで閉じる）") { close() }
                        .skSecondaryButton()
                        .disabled(submitting)
                }
            }
            .padding()
        }
    }

    private func send() async {
        submitting = true
        failed = false
        let ok = await options.submit(session.testResults)
        submitting = false
        if ok { submitted = true } else { failed = true }
    }
}
