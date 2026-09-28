import Foundation
import Observation

struct PracticeOption: Equatable, Identifiable {
    let id: String
    let text: String
}

struct PracticePrompt: Equatable, Identifiable {
    let id: String
    let word: String
    let phonetic: String
    let options: [PracticeOption]
    let correctOptionID: String

    var correctMeaning: String? {
        options.first { $0.id == correctOptionID }?.text
    }
}

enum PracticeAnswer {
    case choice(String)
    case unknown
}

enum PracticePhase: Equatable {
    case question
    case wordCard
    case completed
}

enum PracticeOutcome: Equatable {
    case correct
    case incorrect
}

@MainActor
@Observable
final class PracticeSession {
    private let prompts: [PracticePrompt]
    private(set) var currentIndex = 0
    private(set) var phase: PracticePhase
    private(set) var outcome: PracticeOutcome?

    var totalCount: Int {
        prompts.count
    }

    var canGoToPreviousQuestion: Bool {
        currentIndex > 0 && phase == .question
    }

    var currentPrompt: PracticePrompt? {
        guard phase != .completed else { return nil }
        return prompts.indices.contains(currentIndex) ? prompts[currentIndex] : nil
    }

    var progressText: String {
        let answeredCount: Int
        switch phase {
        case .question:
            answeredCount = currentIndex
        case .wordCard:
            answeredCount = currentIndex + 1
        case .completed:
            answeredCount = prompts.count
        }
        return "\(answeredCount) / \(prompts.count)"
    }

    init(prompts: [PracticePrompt]) {
        self.prompts = prompts
        phase = prompts.isEmpty ? .completed : .question
    }

    func submit(_ answer: PracticeAnswer) {
        guard phase == .question, let prompt = currentPrompt else { return }

        switch answer {
        case .choice(let optionID):
            outcome = optionID == prompt.correctOptionID ? .correct : .incorrect
        case .unknown:
            outcome = .incorrect
        }

        phase = .wordCard
    }

    func continuePractice() {
        guard phase == .wordCard else { return }

        if currentIndex + 1 < prompts.count {
            currentIndex += 1
            outcome = nil
            phase = .question
        } else {
            outcome = nil
            phase = .completed
        }
    }

    func goToPreviousQuestion() {
        guard canGoToPreviousQuestion else { return }
        currentIndex -= 1
        outcome = nil
    }
}

extension PracticePrompt {
    static let sampleSet: [PracticePrompt] = [
        PracticePrompt(
            id: "acquire",
            word: "acquire",
            phonetic: "/əˈkwaɪər/",
            options: [
                PracticeOption(id: "naval", text: "海洋的；海军的；水兵"),
                PracticeOption(id: "happy", text: "快乐的；高兴的"),
                PracticeOption(id: "gain", text: "获得"),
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
                PracticeOption(id: "benefit", text: "益处"),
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
