import Foundation
import Observation

struct PracticeOption: Equatable, Identifiable {
    let id: String
    let text: String
}

struct PracticePrompt: Equatable, Identifiable {
    let id: String
    let word: String
    let options: [PracticeOption]
    let correctOptionID: String
    let correctMeaning: String

    init(id: String, word: String, options: [PracticeOption], correctOptionID: String) throws {
        guard !word.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw PracticePromptError.emptyWord
        }
        guard options.count >= 2 else {
            throw PracticePromptError.insufficientOptions
        }
        guard options.allSatisfy({ !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
            throw PracticePromptError.emptyOptionText
        }

        var optionIDs = Set<String>()
        guard options.allSatisfy({ optionIDs.insert($0.id).inserted }) else {
            throw PracticePromptError.duplicateOptionID
        }
        guard let correctOption = options.first(where: { $0.id == correctOptionID }) else {
            throw PracticePromptError.missingCorrectOption
        }

        self.id = id
        self.word = word
        self.options = options
        self.correctOptionID = correctOptionID
        correctMeaning = correctOption.text
    }
}

enum PracticePromptError: Error, Equatable, LocalizedError {
    case emptyWord
    case insufficientOptions
    case emptyOptionText
    case duplicateOptionID
    case missingCorrectOption

    var errorDescription: String? {
        switch self {
        case .emptyWord:
            return "题目英文内容不能为空。"
        case .insufficientOptions:
            return "词义选择题至少需要两个释义选项。"
        case .emptyOptionText:
            return "释义选项内容不能为空。"
        case .duplicateOptionID:
            return "释义选项 ID 必须唯一。"
        case .missingCorrectOption:
            return "正确答案必须对应一个释义选项。"
        }
    }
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

    var currentPrompt: PracticePrompt? {
        guard phase != .completed else { return nil }
        return prompts.indices.contains(currentIndex) ? prompts[currentIndex] : nil
    }

    init(prompts: [PracticePrompt]) {
        self.prompts = prompts
        phase = prompts.isEmpty ? .completed : .question
    }

    func submitChoice(_ optionID: String) {
        guard phase == .question, let prompt = currentPrompt else { return }
        outcome = optionID == prompt.correctOptionID ? .correct : .incorrect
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
}

extension PracticePrompt {
    static let sampleSet: [PracticePrompt] = [
        makeSample(
            id: "acquire",
            word: "acquire",
            options: [
                PracticeOption(id: "naval", text: "海洋的；海军的；水兵"),
                PracticeOption(id: "happy", text: "快乐的；高兴的"),
                PracticeOption(id: "gain", text: "获得"),
                PracticeOption(id: "slow", text: "慢的；慢慢地；减慢")
            ],
            correctOptionID: "gain"
        ),
        makeSample(
            id: "benefit",
            word: "benefit",
            options: [
                PracticeOption(id: "assist", text: "帮助；协助"),
                PracticeOption(id: "benefit", text: "益处"),
                PracticeOption(id: "arrange", text: "安排；整理"),
                PracticeOption(id: "appear", text: "出现；似乎")
            ],
            correctOptionID: "benefit"
        ),
        makeSample(
            id: "curious",
            word: "curious",
            options: [
                PracticeOption(id: "certain", text: "确定的；无疑的"),
                PracticeOption(id: "curious", text: "好奇的"),
                PracticeOption(id: "useful", text: "有用的"),
                PracticeOption(id: "quiet", text: "安静的")
            ],
            correctOptionID: "curious"
        )
    ]

    private static func makeSample(
        id: String,
        word: String,
        options: [PracticeOption],
        correctOptionID: String
    ) -> PracticePrompt {
        do {
            return try PracticePrompt(id: id, word: word, options: options, correctOptionID: correctOptionID)
        } catch {
            preconditionFailure("Invalid sample prompt '\(id)': \(error.localizedDescription)")
        }
    }
}
