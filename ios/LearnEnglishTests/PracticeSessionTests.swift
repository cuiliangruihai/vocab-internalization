import XCTest
@testable import LearnEnglish

@MainActor
final class PracticeSessionTests: XCTestCase {
    func testCorrectChoiceShowsWordCard() {
        let session = PracticeSession(prompts: [.acquire])

        session.submit(.choice("gain"))

        XCTAssertEqual(session.phase, .wordCard)
        XCTAssertEqual(session.outcome, .correct)
        XCTAssertEqual(session.progressText, "1 / 1")
    }

    func testWrongChoiceShowsIncorrectWordCard() {
        let session = PracticeSession(prompts: [.acquire])

        session.submit(.choice("naval"))

        XCTAssertEqual(session.phase, .wordCard)
        XCTAssertEqual(session.outcome, .incorrect)
    }

    func testUnknownAnswerIsIncorrect() {
        let session = PracticeSession(prompts: [.acquire])

        session.submit(.unknown)

        XCTAssertEqual(session.phase, .wordCard)
        XCTAssertEqual(session.outcome, .incorrect)
    }

    func testContinuingFromWordCardAdvancesToNextSample() {
        let session = PracticeSession(prompts: [.acquire, .benefit])
        session.submit(.choice("gain"))

        session.continuePractice()

        XCTAssertEqual(session.currentPrompt?.id, "benefit")
        XCTAssertEqual(session.phase, .question)
        XCTAssertNil(session.outcome)
        XCTAssertEqual(session.progressText, "1 / 2")
    }

    func testContinuingFromFinalWordCardCompletesTheSet() {
        let session = PracticeSession(prompts: [.acquire])
        session.submit(.unknown)

        session.continuePractice()

        XCTAssertEqual(session.phase, .completed)
        XCTAssertNil(session.currentPrompt)
    }
}

private extension PracticePrompt {
    static let acquire = PracticePrompt(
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
    )

    static let benefit = PracticePrompt(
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
    )
}
