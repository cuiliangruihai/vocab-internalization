import Foundation
import XCTest
@testable import VocabWidgetHelper

final class ConnectionMonitorTests: XCTestCase {
  @MainActor
  func testOnlineServicesUpdateTheSnapshot() async {
    let oldDate = Date(timeIntervalSince1970: 100)
    let store = InMemoryStore(snapshot: WidgetSnapshot(
      wordBook: WordBookSummary(remainingWords: 50, estimatedDays: 5),
      lastSuccessfulSyncAt: oldDate
    ))
    let client = MockHTTPClient(responses: [
      "http://127.0.0.1:5173/": HTTPResponse(data: Data(), statusCode: 200),
      "http://127.0.0.1:5174/api/health": HTTPResponse(data: Data(#"{"ok":true}"#.utf8), statusCode: 200),
      "http://127.0.0.1:5174/api/wordbook": HTTPResponse(data: Data(#"{"word_book":{"name":"CET4/6 词汇表","total_words":5000,"matched_items":1200,"remaining_words":3800,"estimated_days":380,"daily_new_goal":10,"coverage_percent":24.0}}"#.utf8), statusCode: 200)
    ])
    let monitor = ConnectionMonitor(client: client, store: store)

    await monitor.refreshNow()

    XCTAssertEqual(monitor.snapshot.connection.frontend, .online)
    XCTAssertEqual(monitor.snapshot.connection.backend, .online)
    XCTAssertEqual(monitor.snapshot.connection.sync, .success)
    XCTAssertEqual(monitor.snapshot.wordBook?.remainingWords, 3800)
    XCTAssertEqual(monitor.snapshot.wordBook?.estimatedDays, 380)
    XCTAssertNotEqual(monitor.snapshot.lastSuccessfulSyncAt, oldDate)
    XCTAssertEqual(store.snapshot, monitor.snapshot)
  }

  @MainActor
  func testFrontendOfflineDoesNotPreventBackendSync() async {
    let client = MockHTTPClient(responses: [
      "http://127.0.0.1:5173/": URLError(.cannotConnectToHost),
      "http://127.0.0.1:5174/api/health": HTTPResponse(data: Data(#"{"ok":true}"#.utf8), statusCode: 200),
      "http://127.0.0.1:5174/api/wordbook": HTTPResponse(data: Data(#"{"word_book":{"remaining_words":120,"estimated_days":12,"daily_new_goal":10}}"#.utf8), statusCode: 200)
    ])
    let monitor = ConnectionMonitor(client: client, store: InMemoryStore())

    await monitor.refreshNow()

    XCTAssertEqual(monitor.snapshot.connection.frontend, .offline)
    XCTAssertEqual(monitor.snapshot.connection.backend, .online)
    XCTAssertEqual(monitor.snapshot.connection.sync, .success)
    XCTAssertEqual(monitor.snapshot.wordBook?.remainingWords, 120)
  }

  @MainActor
  func testBackendOfflineRetainsLastSuccessfulData() async {
    let previous = WordBookSummary(remainingWords: 88, estimatedDays: 9)
    let store = InMemoryStore(snapshot: WidgetSnapshot(wordBook: previous))
    let client = MockHTTPClient(responses: [
      "http://127.0.0.1:5173/": HTTPResponse(data: Data(), statusCode: 200),
      "http://127.0.0.1:5174/api/health": URLError(.cannotConnectToHost)
    ])
    let monitor = ConnectionMonitor(client: client, store: store)

    await monitor.refreshNow()

    XCTAssertEqual(monitor.snapshot.connection.frontend, .online)
    XCTAssertEqual(monitor.snapshot.connection.backend, .offline)
    XCTAssertEqual(monitor.snapshot.connection.sync, .failed)
    XCTAssertEqual(monitor.snapshot.wordBook, previous)
  }

  @MainActor
  func testMalformedWordBookDoesNotOverwriteLastSuccessfulData() async {
    let previous = WordBookSummary(remainingWords: 33, estimatedDays: 4)
    let store = InMemoryStore(snapshot: WidgetSnapshot(wordBook: previous))
    let client = MockHTTPClient(responses: [
      "http://127.0.0.1:5173/": HTTPResponse(data: Data(), statusCode: 200),
      "http://127.0.0.1:5174/api/health": HTTPResponse(data: Data(#"{"ok":true}"#.utf8), statusCode: 200),
      "http://127.0.0.1:5174/api/wordbook": HTTPResponse(data: Data("not-json".utf8), statusCode: 200)
    ])
    let monitor = ConnectionMonitor(client: client, store: store)

    await monitor.refreshNow()

    XCTAssertEqual(monitor.snapshot.connection.backend, .online)
    XCTAssertEqual(monitor.snapshot.connection.sync, .failed)
    XCTAssertEqual(monitor.snapshot.wordBook, previous)
  }
}

private final class MockHTTPClient: HTTPClient {
  enum Result {
    case response(HTTPResponse)
    case error(Error)
  }

  private let responses: [String: Result]

  init(responses: [String: Any]) {
    self.responses = responses.mapValues { value in
      if let response = value as? HTTPResponse { return .response(response) }
      return .error(value as? Error ?? URLError(.unknown))
    }
  }

  func request(_ url: URL) async throws -> HTTPResponse {
    switch responses[url.absoluteString] ?? .error(URLError(.resourceUnavailable)) {
    case let .response(response): return response
    case let .error(error): throw error
    }
  }
}

private final class InMemoryStore: SnapshotStore {
  var snapshot: WidgetSnapshot

  init(snapshot: WidgetSnapshot = .empty) {
    self.snapshot = snapshot
  }

  func load() -> WidgetSnapshot { snapshot }

  func save(_ snapshot: WidgetSnapshot) throws {
    self.snapshot = snapshot
  }
}
