import SwiftUI
import WidgetKit

struct VocabProgressEntry: TimelineEntry {
  let date: Date
  let snapshot: WidgetSnapshot
}

struct VocabProgressProvider: TimelineProvider {
  func placeholder(in context: Context) -> VocabProgressEntry {
    VocabProgressEntry(date: Date(), snapshot: WidgetSnapshot(
      wordBook: WordBookSummary(
        totalWords: 5000,
        matchedWords: 1200,
        remainingWords: 3800,
        estimatedDays: 380,
        dailyGoal: 10,
        coveragePercent: 24
      ),
      connection: ConnectionSnapshot(frontend: .online, backend: .online, sync: .success),
      lastSuccessfulSyncAt: Date(),
      checkedAt: Date()
    ))
  }

  func getSnapshot(in context: Context, completion: @escaping (VocabProgressEntry) -> Void) {
    completion(VocabProgressEntry(date: Date(), snapshot: SharedSnapshotStore.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<VocabProgressEntry>) -> Void) {
    let entry = VocabProgressEntry(date: Date(), snapshot: SharedSnapshotStore.load())
    let refreshDate = Date().addingTimeInterval(15 * 60)
    completion(Timeline(entries: [entry], policy: .after(refreshDate)))
  }
}

struct VocabProgressWidgetEntryView: View {
  @Environment(\.widgetFamily) private var family
  let entry: VocabProgressEntry

  var body: some View {
    Group {
      if family == .systemSmall {
        SmallWidgetView(snapshot: entry.snapshot)
      } else {
        MediumWidgetView(snapshot: entry.snapshot)
      }
    }
    .padding()
    .modifier(WidgetBackgroundModifier())
    .widgetURL(URL(string: "vocabinternalization://wordbook"))
  }
}

private struct WidgetBackgroundModifier: ViewModifier {
  private let backgroundColor = Color(red: 1.0, green: 0.875, blue: 0.365)

  @ViewBuilder
  func body(content: Content) -> some View {
    if #available(macOS 14.0, *) {
      content.containerBackground(for: .widget) {
        backgroundColor
      }
    } else {
      content.background {
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(backgroundColor)
      }
    }
  }
}

private struct SmallWidgetView: View {
  let snapshot: WidgetSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Image(systemName: "book.closed.fill")
        Spacer()
        ConnectionDot(status: overallStatus)
      }
      .foregroundStyle(.black.opacity(0.7))

      if let book = snapshot.wordBook {
        Text(book.remainingWords.formatted())
          .font(.system(size: 32, weight: .black, design: .rounded))
          .minimumScaleFactor(0.65)
          .lineLimit(1)
        Text("剩余单词")
          .font(.caption.weight(.bold))
        Text("预计 \(book.estimatedDays) 天")
          .font(.callout.weight(.semibold))
      } else {
        Text("等待同步")
          .font(.title3.weight(.black))
        Text("请启动 Web/API")
          .font(.caption.weight(.semibold))
      }

      if snapshot.connection.sync == .failed {
        Text("数据可能已过期")
          .font(.caption2.weight(.bold))
          .foregroundStyle(.red)
      }
    }
  }

  private var overallStatus: ConnectionStatus {
    snapshot.connection.sync == .success ? .online : .offline
  }
}

private struct MediumWidgetView: View {
  let snapshot: WidgetSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        VStack(alignment: .leading, spacing: 2) {
          Text(snapshot.wordBook?.name ?? "CET4/6 词汇表")
            .font(.headline.weight(.black))
          Text("词汇进度")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.black.opacity(0.6))
        }
        Spacer()
        Image(systemName: "book.closed.fill")
          .font(.title2)
      }

      if let book = snapshot.wordBook {
        HStack(alignment: .firstTextBaseline, spacing: 18) {
          Metric(value: book.remainingWords.formatted(), label: "剩余单词")
          Metric(value: "\(book.estimatedDays)", label: "预计天数")
          Metric(value: "\(book.dailyGoal)", label: "每日目标")
        }
        ProgressView(value: min(max(book.coveragePercent / 100, 0), 1))
          .tint(.black)
        Text("已完成 \(book.coveragePercent.formatted(.number.precision(.fractionLength(1))))%")
          .font(.caption2.weight(.bold))
      } else {
        Text("等待 Web/API 首次同步")
          .font(.headline.weight(.bold))
      }

      HStack(spacing: 12) {
        StatusBadge(title: "Web", status: snapshot.connection.frontend)
        StatusBadge(title: "API", status: snapshot.connection.backend)
        StatusBadge(title: "同步", status: snapshot.connection.sync)
        Spacer()
      }

      if snapshot.connection.sync == .failed {
        Text("数据可能已过期 · 请检查菜单栏助手")
          .font(.caption2.weight(.bold))
          .foregroundStyle(.red)
      }
    }
  }
}

private struct Metric: View {
  let value: String
  let label: String

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(value)
        .font(.system(size: 22, weight: .black, design: .rounded))
        .minimumScaleFactor(0.65)
        .lineLimit(1)
      Text(label)
        .font(.caption2.weight(.bold))
        .foregroundStyle(.black.opacity(0.65))
    }
  }
}

private struct StatusBadge: View {
  let title: String
  let status: ConnectionStatus

  var body: some View {
    HStack(spacing: 4) {
      ConnectionDot(status: status)
      Text("\(title) \(status.label)")
        .font(.caption2.weight(.bold))
    }
  }
}

private struct ConnectionDot: View {
  let status: ConnectionStatus

  var body: some View {
    Circle()
      .fill(status.color)
      .frame(width: 8, height: 8)
  }
}

private extension ConnectionStatus {
  var color: Color {
    switch self {
    case .online, .success: return .green
    case .offline, .failed: return .red
    case .unknown: return .gray
    }
  }
}

struct VocabProgressWidget: Widget {
  let kind = "VocabProgressWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: VocabProgressProvider()) { entry in
      VocabProgressWidgetEntryView(entry: entry)
    }
    .configurationDisplayName("词汇进度")
    .description("查看剩余单词、预计学习天数和本地服务连接状态")
    .supportedFamilies([.systemSmall, .systemMedium])
  }
}

@main
struct VocabProgressWidgetBundle: WidgetBundle {
  var body: some Widget {
    VocabProgressWidget()
  }
}
