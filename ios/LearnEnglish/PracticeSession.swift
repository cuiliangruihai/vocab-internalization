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
