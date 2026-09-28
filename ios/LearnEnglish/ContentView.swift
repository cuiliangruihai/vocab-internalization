import AVFoundation
import SwiftUI

struct ContentView: View {
    @State private var session = PracticeSession(prompts: PracticePrompt.sampleSet)
    @State private var pronouncer = WordPronouncer()

    var body: some View {
        VStack(spacing: 0) {
            header
                .padding(.horizontal, 20)
                .padding(.top, 12)

            switch session.phase {
            case .question:
                questionView
            case .wordCard:
                wordCardView
            case .completed:
                completedView
            }
        }
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Palette.canvas.ignoresSafeArea())
        .preferredColorScheme(.light)
    }

    private var header: some View {
        HStack {
            Text(session.progressText)
                .font(.system(size: 18, weight: .bold, design: .rounded))
                .foregroundStyle(Palette.ink)
                .accessibilityLabel("进度，\(session.progressText)")

            Spacer()

            Button {
                session.goToPreviousQuestion()
            } label: {
                Label("上一题", systemImage: "arrow.left")
                    .font(.system(size: 16, weight: .semibold, design: .rounded))
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .foregroundStyle(session.canGoToPreviousQuestion ? Palette.ink : Palette.muted)
                    .background(Palette.paper, in: Capsule())
            }
            .disabled(!session.canGoToPreviousQuestion)
            .accessibilityIdentifier("previousQuestion")
        }
    }

    private var questionView: some View {
        GeometryReader { geometry in
            if let prompt = session.currentPrompt {
                let wordPanelHeight = min(250, max(190, geometry.size.height * 0.34))
                let choiceHeight = max(64, (geometry.size.height - wordPanelHeight - 22) / CGFloat(prompt.options.count))

                VStack(spacing: 0) {
                    wordPanel(isReview: false)
                        .frame(height: wordPanelHeight)
                        .padding(.horizontal, 20)
                        .padding(.top, 22)

                    ForEach(Array(prompt.options.enumerated()), id: \.element.id) { index, option in
                        let style = Palette.answerStyles[index % Palette.answerStyles.count]

                        Button {
                            session.submitChoice(option.id)
                        } label: {
                            HStack {
                                Text(option.text)
                                    .font(.system(size: 19, weight: .bold, design: .rounded))
                                    .multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .foregroundStyle(style.foreground)
                            .padding(.horizontal, 22)
                            .frame(maxWidth: .infinity, minHeight: 64)
                            .frame(height: choiceHeight)
                            .background {
                                style.background
                                    .ignoresSafeArea(edges: index == prompt.options.count - 1 ? .bottom : [])
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("answer-\(option.id)")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private var wordCardView: some View {
        VStack(spacing: 18) {
            if let prompt = session.currentPrompt {
                wordPanel(isReview: true)

                Text(session.outcome == .correct ? "答对了" : "答错了")
                    .font(.system(size: 17, weight: .heavy, design: .rounded))
                    .foregroundStyle(session.outcome == .correct ? Palette.green : Palette.berry)

                Text(prompt.correctMeaning ?? "")
                    .font(.system(size: 23, weight: .bold, design: .rounded))
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 12)

                Button {
                    session.continuePractice()
                } label: {
                    Text("继续")
                        .font(.system(size: 18, weight: .heavy, design: .rounded))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 58)
                        .background(Palette.violet, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("continuePractice")
            }
        }
        .padding(22)
        .frame(maxWidth: .infinity, minHeight: 390)
        .background(Palette.paper, in: RoundedRectangle(cornerRadius: 30, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 30, style: .continuous)
                .stroke(Palette.mint, lineWidth: 2)
        }
        .padding(.horizontal, 20)
        .padding(.top, 22)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var completedView: some View {
        VStack(spacing: 18) {
            Spacer(minLength: 72)
            Image(systemName: "sparkles")
                .font(.system(size: 52, weight: .bold))
                .foregroundStyle(Palette.violet)
            Text("练完了")
                .font(.system(size: 38, weight: .black, design: .rounded))
                .foregroundStyle(Palette.ink)
            Text("\(session.totalCount) / \(session.totalCount)")
                .font(.system(size: 17, weight: .bold, design: .rounded))
                .foregroundStyle(Palette.muted)
            Spacer(minLength: 150)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("practiceCompleted")
    }

    private func wordPanel(isReview: Bool) -> some View {
        VStack(spacing: 16) {
            if let prompt = session.currentPrompt {
                Text(prompt.word)
                    .font(.system(size: 58, weight: .black, design: .serif))
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                    .foregroundStyle(Palette.ink)
                    .accessibilityIdentifier("currentWord")

                Button {
                    pronouncer.speak(prompt.word)
                } label: {
                    Label("重播", systemImage: "speaker.wave.2.fill")
                        .font(.system(size: 15, weight: .bold, design: .rounded))
                        .foregroundStyle(Palette.ink)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 11)
                        .background(Palette.paper, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("replayPronunciation")
            }
        }
        .frame(maxWidth: .infinity, minHeight: isReview ? 230 : 220)
        .background(isReview ? Palette.paper : Palette.canvas, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .overlay {
            if !isReview {
                RoundedRectangle(cornerRadius: 28, style: .continuous)
                    .stroke(Palette.mint, lineWidth: 2)
            }
        }
    }
}

@MainActor
private final class WordPronouncer {
    private let synthesizer = AVSpeechSynthesizer()

    func speak(_ word: String) {
        synthesizer.stopSpeaking(at: .immediate)
        let utterance = AVSpeechUtterance(string: word)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate
        synthesizer.speak(utterance)
    }
}

private enum Palette {
    static let ink = Color(red: 0.20, green: 0.07, blue: 0.18)
    static let muted = Color(red: 0.45, green: 0.36, blue: 0.43)
    static let canvas = Color(red: 0.98, green: 0.94, blue: 0.88)
    static let paper = Color(red: 1.00, green: 0.97, blue: 0.90)
    static let mint = Color(red: 0.76, green: 0.88, blue: 0.83)
    static let violet = Color(red: 0.47, green: 0.25, blue: 0.92)
    static let berry = Color(red: 0.75, green: 0.09, blue: 0.30)
    static let green = Color(red: 0.09, green: 0.46, blue: 0.25)
    static let answerStyles: [AnswerStyle] = [
        AnswerStyle(background: Color(red: 0.91, green: 0.20, blue: 0.14), foreground: .white),
        AnswerStyle(background: Color(red: 1.00, green: 0.54, blue: 0.38), foreground: ink),
        AnswerStyle(background: Color(red: 0.78, green: 0.10, blue: 0.31), foreground: .white),
        AnswerStyle(background: Color(red: 0.30, green: 0.04, blue: 0.16), foreground: .white)
    ]
}

private struct AnswerStyle {
    let background: Color
    let foreground: Color
}
