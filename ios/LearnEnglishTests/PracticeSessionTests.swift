import XCTest
@testable import LearnEnglish

@MainActor
final class PracticeSessionTests: XCTestCase {
    func testCorrectChoiceShowsWordCard() {
        let session = PracticeSession(prompts: [PracticePrompt.sampleSet[0]])

        session.submitChoice("gain")

        XCTAssertEqual(session.phase, .wordCard)
        XCTAssertEqual(session.outcome, .correct)
        XCTAssertEqual(session.progressText, "1 / 1")
        XCTAssertEqual(session.currentPrompt?.correctMeaning, "获得")
    }

    func testWrongChoiceShowsIncorrectWordCard() {
        let session = PracticeSession(prompts: [PracticePrompt.sampleSet[0]])

        session.submitChoice("naval")

        XCTAssertEqual(session.phase, .wordCard)
        XCTAssertEqual(session.outcome, .incorrect)
    }

    func testContinuingFromWordCardAdvancesToNextSample() {
        let session = PracticeSession(prompts: Array(PracticePrompt.sampleSet.prefix(2)))
        session.submitChoice("gain")

        session.continuePractice()

        XCTAssertEqual(session.currentPrompt?.id, "benefit")
        XCTAssertEqual(session.phase, .question)
        XCTAssertNil(session.outcome)
        XCTAssertEqual(session.progressText, "1 / 2")
    }

    func testContinuingFromFinalWordCardCompletesTheSet() {
        let session = PracticeSession(prompts: [PracticePrompt.sampleSet[0]])
        session.submitChoice("gain")

        session.continuePractice()

        XCTAssertEqual(session.phase, .completed)
        XCTAssertNil(session.currentPrompt)
    }
}
