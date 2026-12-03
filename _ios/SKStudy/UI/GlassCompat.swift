import SwiftUI

extension Color {
    /// SK Study のメインカラー（Web 版の theme-color と同じ）
    static let skBlue = Color(red: 0x25 / 255, green: 0x68 / 255, blue: 0xED / 255)
}

// iOS 26 以降は Liquid Glass、iOS 17〜25 は Material にそろえる。
// 標準の TabView・NavigationStack・ツールバー・シートは、iOS 26 でビルドすれば自動で Liquid Glass になる。
// ここでは、画面の中のカードやボタンなど、自分で作る部品だけを切りかえる。
extension View {
    @ViewBuilder
    func skGlass(cornerRadius: CGFloat = 20, interactive: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if interactive {
                self.glassEffect(.regular.interactive(), in: .rect(cornerRadius: cornerRadius))
            } else {
                self.glassEffect(.regular, in: .rect(cornerRadius: cornerRadius))
            }
        } else {
            self.background(.regularMaterial, in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        }
    }

    /// 丸い（カプセルの）ガラス。浮かぶボタン向け
    @ViewBuilder
    func skGlassCapsule(interactive: Bool = true) -> some View {
        if #available(iOS 26.0, *) {
            if interactive {
                self.glassEffect(.regular.interactive(), in: .capsule)
            } else {
                self.glassEffect(.regular, in: .capsule)
            }
        } else {
            self.background(.regularMaterial, in: Capsule())
        }
    }

    /// 主なボタン
    @ViewBuilder
    func skProminentButton() -> some View {
        if #available(iOS 26.0, *) {
            self.buttonStyle(.glassProminent)
        } else {
            self.buttonStyle(.borderedProminent)
        }
    }

    /// 2 番目のボタン
    @ViewBuilder
    func skSecondaryButton() -> some View {
        if #available(iOS 26.0, *) {
            self.buttonStyle(.glass)
        } else {
            self.buttonStyle(.bordered)
        }
    }
}

/// 背景。上のほうに SK ブルーをうっすら敷く（ガラスの部品が透けて見えるように）
struct SKBackground: View {
    var body: some View {
        ZStack(alignment: .top) {
            Color(.systemGroupedBackground)
            LinearGradient(
                colors: [Color.skBlue.opacity(0.22), Color.skBlue.opacity(0)],
                startPoint: .top, endPoint: .bottom
            )
            .frame(height: 320)
        }
        .ignoresSafeArea()
    }
}

/// 言語のバッジ（EN / KO / ZH …）
struct LangBadge: View {
    let set: WordSet
    var size: CGFloat = 44

    private var color: Color {
        switch set.lang {
        case "en": return .skBlue
        case "ko": return .pink
        case "zh": return .orange
        default: return .teal
        }
    }

    var body: some View {
        Text(set.langBadge)
            .font(.system(size: size * 0.34, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(color.gradient, in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// 円の進み具合
struct RingView: View {
    let value: Double
    var lineWidth: CGFloat = 10
    var color: Color = .skBlue

    var body: some View {
        ZStack {
            Circle().stroke(color.opacity(0.18), lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: min(max(value, 0), 1))
                .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.easeOut(duration: 0.5), value: value)
        }
    }
}

extension WordStatus {
    var color: Color {
        switch self {
        case .new: return .gray
        case .weak: return .red
        case .learning: return .orange
        case .mastered: return .green
        }
    }
    var label: String {
        switch self {
        case .new: return "未学習"
        case .weak: return "弱点"
        case .learning: return "記憶中"
        case .mastered: return "記憶済み"
        }
    }
}
