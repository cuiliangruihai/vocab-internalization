import Foundation

enum SharedWidgetConfiguration {
  static let appGroupIdentifier = "group.com.vocabinternalization.app"
  static let snapshotFileName = "widget_snapshot.json"
}

enum ConnectionStatus: String, Codable {
  case online
  case offline
  case success
  case failed
  case unknown

  var label: String {
    switch self {
    case .online: return "在线"
    case .offline: return "离线"
    case .success: return "已同步"
    case .failed: return "同步失败"
    case .unknown: return "未检查"
    }
  }
}

struct WordBookSummary: Codable, Equatable {
  let name: String
  let totalWords: Int
  let matchedWords: Int
  let remainingWords: Int
  let estimatedDays: Int
  let dailyGoal: Int
  let coveragePercent: Double

  init(
    name: String = "CET4/6 词汇表",
    totalWords: Int = 0,
    matchedWords: Int = 0,
    remainingWords: Int = 0,
    estimatedDays: Int = 0,
    dailyGoal: Int = 10,
    coveragePercent: Double = 0
  ) {
    self.name = name
    self.totalWords = totalWords
    self.matchedWords = matchedWords
    self.remainingWords = remainingWords
    self.estimatedDays = estimatedDays
    self.dailyGoal = dailyGoal
    self.coveragePercent = coveragePercent
  }

  private enum CodingKeys: String, CodingKey {
    case name
    case totalWords = "total_words"
    case matchedWords = "matched_items"
    case remainingWords = "remaining_words"
    case estimatedDays = "estimated_days"
    case dailyGoal = "daily_new_goal"
    case coveragePercent = "coverage_percent"
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    name = try container.decodeIfPresent(String.self, forKey: .name) ?? "CET4/6 词汇表"
    totalWords = try container.decodeIfPresent(Int.self, forKey: .totalWords) ?? 0
    matchedWords = try container.decodeIfPresent(Int.self, forKey: .matchedWords) ?? 0
    remainingWords = try container.decodeIfPresent(Int.self, forKey: .remainingWords) ?? 0
    estimatedDays = try container.decodeIfPresent(Int.self, forKey: .estimatedDays) ?? 0
    dailyGoal = try container.decodeIfPresent(Int.self, forKey: .dailyGoal) ?? 10
    coveragePercent = try container.decodeIfPresent(Double.self, forKey: .coveragePercent) ?? 0
  }
}

struct ConnectionSnapshot: Codable, Equatable {
  var frontend: ConnectionStatus = .unknown
  var backend: ConnectionStatus = .unknown
  var sync: ConnectionStatus = .unknown
}

struct WidgetSnapshot: Codable, Equatable {
  let schemaVersion: Int
  var wordBook: WordBookSummary?
  var connection: ConnectionSnapshot
  var lastSuccessfulSyncAt: Date?
  var checkedAt: Date

  init(
    schemaVersion: Int = 1,
    wordBook: WordBookSummary? = nil,
    connection: ConnectionSnapshot = ConnectionSnapshot(),
    lastSuccessfulSyncAt: Date? = nil,
    checkedAt: Date = Date()
  ) {
    self.schemaVersion = schemaVersion
    self.wordBook = wordBook
    self.connection = connection
    self.lastSuccessfulSyncAt = lastSuccessfulSyncAt
    self.checkedAt = checkedAt
  }

  static let empty = WidgetSnapshot()
}

enum SharedSnapshotStore {
  static func snapshotURL(fileManager: FileManager = .default) -> URL? {
    fileManager
      .containerURL(forSecurityApplicationGroupIdentifier: SharedWidgetConfiguration.appGroupIdentifier)?
      .appendingPathComponent(SharedWidgetConfiguration.snapshotFileName)
  }

  static func load(fileManager: FileManager = .default) -> WidgetSnapshot {
    guard let url = snapshotURL(fileManager: fileManager),
          let data = try? Data(contentsOf: url) else {
      return .empty
    }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return (try? decoder.decode(WidgetSnapshot.self, from: data)) ?? .empty
  }

  static func save(
    _ snapshot: WidgetSnapshot,
    fileManager: FileManager = .default
  ) throws {
    guard let url = snapshotURL(fileManager: fileManager) else {
      throw StoreError.appGroupUnavailable
    }
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    let data = try encoder.encode(snapshot)
    try data.write(to: url, options: .atomic)
  }

  enum StoreError: Error {
    case appGroupUnavailable
  }
}
