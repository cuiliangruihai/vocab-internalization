import Combine
import Foundation
import WidgetKit

struct HTTPResponse {
  let data: Data
  let statusCode: Int
}

protocol HTTPClient {
  func request(_ url: URL) async throws -> HTTPResponse
}

struct URLSessionHTTPClient: HTTPClient {
  func request(_ url: URL) async throws -> HTTPResponse {
    var request = URLRequest(url: url)
    request.timeoutInterval = 8
    request.cachePolicy = .reloadIgnoringLocalCacheData
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let httpResponse = response as? HTTPURLResponse else {
      throw URLError(.badServerResponse)
    }
    return HTTPResponse(data: data, statusCode: httpResponse.statusCode)
  }
}

protocol SnapshotStore {
  func load() -> WidgetSnapshot
  func save(_ snapshot: WidgetSnapshot) throws
}

struct AppGroupSnapshotStore: SnapshotStore {
  func load() -> WidgetSnapshot {
    SharedSnapshotStore.load()
  }

  func save(_ snapshot: WidgetSnapshot) throws {
    try SharedSnapshotStore.save(snapshot)
  }
}

@MainActor
final class ConnectionMonitor: ObservableObject {
  @Published private(set) var snapshot: WidgetSnapshot
  @Published private(set) var storeError: String?

  let frontendURL: URL
  let backendHealthURL: URL
  let wordBookURL: URL

  private let client: HTTPClient
  private let store: SnapshotStore
  private var timer: Timer?
  private var isRefreshing = false

  init(
    frontendURL: URL = URL(string: "http://127.0.0.1:5173/")!,
    backendHealthURL: URL = URL(string: "http://127.0.0.1:5174/api/health")!,
    wordBookURL: URL = URL(string: "http://127.0.0.1:5174/api/wordbook")!,
    client: HTTPClient = URLSessionHTTPClient(),
    store: SnapshotStore = AppGroupSnapshotStore()
  ) {
    self.frontendURL = frontendURL
    self.backendHealthURL = backendHealthURL
    self.wordBookURL = wordBookURL
    self.client = client
    self.store = store
    snapshot = store.load()
  }

  deinit {
    timer?.invalidate()
  }

  func start() {
    guard timer == nil else { return }
    refresh()
    timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.refresh()
      }
    }
  }

  func stop() {
    timer?.invalidate()
    timer = nil
  }

  func refresh() {
    Task { [weak self] in
      await self?.refreshNow()
    }
  }

  func refreshNow() async {
    guard !isRefreshing else { return }
    isRefreshing = true
    defer { isRefreshing = false }

    let frontend = await probe(frontendURL) ? ConnectionStatus.online : .offline
    var backend = ConnectionStatus.offline
    var sync = ConnectionStatus.failed
    var nextWordBook = snapshot.wordBook
    var lastSuccessfulSyncAt = snapshot.lastSuccessfulSyncAt

    if let health = try? await client.request(backendHealthURL),
       isSuccessful(health.statusCode),
       healthIsOK(health.data) {
      backend = .online
      if let response = try? await client.request(wordBookURL),
         isSuccessful(response.statusCode),
         let envelope = try? JSONDecoder().decode(WordBookEnvelope.self, from: response.data) {
        nextWordBook = envelope.wordBook
        lastSuccessfulSyncAt = Date()
        sync = .success
      }
    }

    let next = WidgetSnapshot(
      wordBook: nextWordBook,
      connection: ConnectionSnapshot(frontend: frontend, backend: backend, sync: sync),
      lastSuccessfulSyncAt: lastSuccessfulSyncAt,
      checkedAt: Date()
    )
    snapshot = next
    do {
      try store.save(next)
      storeError = nil
    } catch {
      storeError = "共享小组件数据失败：\(error.localizedDescription)"
    }
    WidgetCenter.shared.reloadTimelines(ofKind: "VocabProgressWidget")
  }

  private func probe(_ url: URL) async -> Bool {
    guard let response = try? await client.request(url) else { return false }
    return isSuccessful(response.statusCode)
  }

  private func isSuccessful(_ statusCode: Int) -> Bool {
    (200..<300).contains(statusCode)
  }

  private func healthIsOK(_ data: Data) -> Bool {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return false
    }
    return object["ok"] as? Bool == true
  }
}

private struct WordBookEnvelope: Decodable {
  let wordBook: WordBookSummary

  private enum CodingKeys: String, CodingKey {
    case wordBook = "word_book"
  }
}
