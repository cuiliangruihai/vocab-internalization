import XCTest
@testable import LearnEnglish

final class PracticePromptTests: XCTestCase {
    func testValidPromptExposesItsCorrectMeaning() throws {
        let prompt = try makePrompt()

        XCTAssertEqual(prompt.correctMeaning, "获得")
    }

    func testRejectsBlankWord() {
        assertPromptRejected(.emptyWord, word: " \n")
    }

    func testRejectsFewerThanTwoOptions() {
        assertPromptRejected(
            .insufficientOptions,
            options: [PracticeOption(id: "gain", text: "获得")]
        )
    }

    func testRejectsBlankOptionText() {
        assertPromptRejected(
            .emptyOptionText,
            options: [
                PracticeOption(id: "gain", text: " \n"),
                PracticeOption(id: "obtain", text: "得到")
            ]
        )
    }

    func testRejectsDuplicateOptionIDs() {
        assertPromptRejected(
            .duplicateOptionID,
            options: [
                PracticeOption(id: "gain", text: "获得"),
                PracticeOption(id: "gain", text: "得到")
            ]
        )
    }

    func testRejectsMissingCorrectOption() {
        assertPromptRejected(.missingCorrectOption, correctOptionID: "absent")
    }

    private func makePrompt(
        word: String = "acquire",
        options: [PracticeOption] = [
            PracticeOption(id: "gain", text: "获得"),
            PracticeOption(id: "lose", text: "失去")
        ],
        correctOptionID: String = "gain"
    ) throws -> PracticePrompt {
        try PracticePrompt(
            id: "acquire",
            word: word,
            options: options,
            correctOptionID: correctOptionID
        )
    }

    private func assertPromptRejected(
        _ expectedError: PracticePromptError,
        word: String = "acquire",
        options: [PracticeOption] = [
            PracticeOption(id: "gain", text: "获得"),
            PracticeOption(id: "lose", text: "失去")
        ],
        correctOptionID: String = "gain"
    ) {
        XCTAssertThrowsError(
            try makePrompt(word: word, options: options, correctOptionID: correctOptionID)
        ) { error in
            XCTAssertEqual(error as? PracticePromptError, expectedError)
            XCTAssertFalse(error.localizedDescription.isEmpty)
        }
    }
}
