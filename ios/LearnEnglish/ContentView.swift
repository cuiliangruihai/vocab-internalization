import AVFoundation
import SwiftUI

struct ContentView: View {
    @State private var session = PracticeSession(prompts: PracticePrompt.sampleSet)
    @State private var pronouncer = WordPronouncer()

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 18) {
                    header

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
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 20)
                .padding(.top, 12)
                .padding(.bottom, 24)
                .frame(minHeight: geometry.size.height, alignment: .top)
            }
            .scrollIndicators(.hidden)
            .background(Palette.butter.ignoresSafeArea())
        }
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
        VStack(spacing: 18) {
            wordPanel(isReview: false)

            if let prompt = session.currentPrompt {
                VStack(spacing: 10) {
                    ForEach(Array(prompt.options.enumerated()), id: \.element.id) { index, option in
                        Button {
                            session.submit(.choice(option.id))
                        } label: {
                            HStack {
                                Text(option.text)
                                    .font(.system(size: 17, weight: .bold, design: .rounded))
                                    .multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                            }
                            .foregroundStyle(index == 1 ? Palette.ink : .white)
                            .padding(.horizontal, 20)
                            .frame(maxWidth: .infinity, minHeight: 70)
                            .background(Palette.answerColors[index % Palette.answerColors.count], in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("answer-\(option.id)")
                    }
                }
            }

            Button {
                session.submit(.unknown)
            } label: {
                Text("不知道")
                    .font(.system(size: 16, weight: .bold, design: .rounded))
                    .foregroundStyle(Palette.ink)
                    .padding(.horizontal, 23)
                    .padding(.vertical, 13)
                    .background(Palette.paper, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("unknownAnswer")
        }
    }

    private var wordCardView: some View {
        VStack(spacing: 20) {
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
                .stroke(Palette.mint, lineWidth: 3)
        }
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
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("practiceCompleted")
    }

    private func wordPanel(isReview: Bool) -> some View {
        VStack(spacing: 12) {
            if let prompt = session.currentPrompt {
                Text(prompt.word)
                    .font(.system(size: 54, weight: .black, design: .serif))
                    .minimumScaleFactor(0.6)
                    .lineLimit(1)
                    .foregroundStyle(Palette.ink)
                    .accessibilityIdentifier("currentWord")

                Text(prompt.phonetic)
                    .font(.system(size: 17, weight: .medium, design: .rounded))
                    .foregroundStyle(Palette.muted)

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
        .frame(maxWidth: .infinity, minHeight: isReview ? 240 : 230)
        .padding(18)
        .background(Palette.sky, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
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
    static let butter = Color(red: 1.00, green: 0.79, blue: 0.27)
    static let paper = Color(red: 1.00, green: 0.96, blue: 0.86)
    static let sky = Color(red: 0.52, green: 0.86, blue: 1.00)
    static let mint = Color(red: 0.22, green: 0.82, blue: 0.69)
    static let violet = Color(red: 0.47, green: 0.25, blue: 0.92)
    static let berry = Color(red: 0.75, green: 0.09, blue: 0.30)
    static let green = Color(red: 0.09, green: 0.46, blue: 0.25)
    static let answerColors: [Color] = [
        Color(red: 0.91, green: 0.20, blue: 0.14),
        Color(red: 1.00, green: 0.54, blue: 0.38),
        Color(red: 0.78, green: 0.10, blue: 0.31),
        Color(red: 0.30, green: 0.04, blue: 0.16)
    ]
}

private extension PracticePrompt {
    static let sampleSet: [PracticePrompt] = [
        PracticePrompt(
            id: "acquire",
            word: "acquire",
            phonetic: "/əˈkwaɪər/",
            options: [
                PracticeOption(id: "naval", text: "海洋的；海军的；水兵"),
                PracticeOption(id: "happy", text: "快乐的；高兴的"),
                PracticeOption(id: "gain", text: "获得；学到"),
                PracticeOption(id: "slow", text: "慢的；慢慢地；减慢")
            ],
            correctOptionID: "gain"
        ),
        PracticePrompt(
            id: "benefit",
            word: "benefit",
            phonetic: "/ˈbenɪfɪt/",
            options: [
                PracticeOption(id: "assist", text: "帮助；协助"),
                PracticeOption(id: "benefit", text: "益处；使受益"),
                PracticeOption(id: "arrange", text: "安排；整理"),
                PracticeOption(id: "appear", text: "出现；似乎")
            ],
            correctOptionID: "benefit"
        ),
        PracticePrompt(
            id: "curious",
            word: "curious",
            phonetic: "/ˈkjʊriəs/",
            options: [
                PracticeOption(id: "certain", text: "确定的；无疑的"),
                PracticeOption(id: "curious", text: "好奇的"),
                PracticeOption(id: "useful", text: "有用的"),
                PracticeOption(id: "quiet", text: "安静的")
            ],
            correctOptionID: "curious"
        )
    ]
}
