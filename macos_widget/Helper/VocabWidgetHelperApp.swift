import AppKit
import ServiceManagement
import SwiftUI

@main
struct VocabWidgetHelperApp: App {
  @StateObject private var monitor: ConnectionMonitor

  init() {
    LoginItemManager.configureDefault()
    let monitor = ConnectionMonitor()
    _monitor = StateObject(wrappedValue: monitor)
    Task { @MainActor in
      monitor.start()
    }
  }

  var body: some Scene {
    MenuBarExtra("词汇同步", systemImage: "book.closed.fill") {
      MenuBarView(monitor: monitor)
        .onAppear { monitor.start() }
        .onOpenURL { _ in monitor.start() }
    }
    .menuBarExtraStyle(.window)
  }
}

struct MenuBarView: View {
  @ObservedObject var monitor: ConnectionMonitor
  @State private var launchAtLogin = LoginItemManager.isEnabled
  @State private var launchError: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("词汇进度同步")
          .font(.headline)
        Spacer()
        Button {
          monitor.refresh()
        } label: {
          Image(systemName: "arrow.clockwise")
        }
        .buttonStyle(.plain)
        .help("立即刷新")
      }

      if let book = monitor.snapshot.wordBook {
        VStack(alignment: .leading, spacing: 3) {
          Text(book.name)
            .font(.subheadline.weight(.semibold))
          Text("还剩 \(book.remainingWords.formatted()) 词 · 预计 \(book.estimatedDays) 天")
            .font(.title3.weight(.bold))
          Text("每日目标 \(book.dailyGoal) 词 · 已完成 \(book.coveragePercent.formatted(.number.precision(.fractionLength(1))))%")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      } else {
        Text("等待 Web/API 首次同步")
          .foregroundStyle(.secondary)
      }

      Divider()

      StatusRow(title: "Web 前端", status: monitor.snapshot.connection.frontend)
      StatusRow(title: "API 后端", status: monitor.snapshot.connection.backend)
      StatusRow(title: "词汇同步", status: monitor.snapshot.connection.sync)

      if let date = monitor.snapshot.lastSuccessfulSyncAt {
        Text("上次成功同步：\(date.formatted(date: .omitted, time: .shortened))")
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      if let storeError = monitor.storeError {
        Text(storeError)
          .font(.caption)
          .foregroundStyle(.red)
      }

      Divider()

      Toggle("登录 macOS 时自动启动", isOn: Binding(
        get: { launchAtLogin },
        set: { value in
          do {
            try LoginItemManager.setEnabled(value)
            launchAtLogin = value
            launchError = nil
          } catch {
            launchError = error.localizedDescription
          }
        }
      ))
      .toggleStyle(.checkbox)

      if let launchError {
        Text("自动启动设置失败：\(launchError)")
          .font(.caption)
          .foregroundStyle(.red)
      }

      Button("退出同步助手") {
        NSApplication.shared.terminate(nil)
      }
      .keyboardShortcut("q")
    }
    .padding(16)
    .frame(width: 340)
  }
}

struct StatusRow: View {
  let title: String
  let status: ConnectionStatus

  var body: some View {
    HStack(spacing: 8) {
      Circle()
        .fill(status.color)
        .frame(width: 8, height: 8)
      Text(title)
      Spacer()
      Text(status.label)
        .foregroundStyle(.secondary)
    }
    .font(.callout)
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

enum LoginItemManager {
  private static let preferenceKey = "vocabWidgetLaunchPreferenceSet"

  static var isEnabled: Bool {
    SMAppService.mainApp.status == .enabled
  }

  static func configureDefault() {
    let defaults = UserDefaults.standard
    guard !defaults.bool(forKey: preferenceKey) else { return }
    if SMAppService.mainApp.status == .notRegistered {
      try? SMAppService.mainApp.register()
    }
    defaults.set(true, forKey: preferenceKey)
  }

  static func setEnabled(_ enabled: Bool) throws {
    UserDefaults.standard.set(true, forKey: preferenceKey)
    if enabled {
      try SMAppService.mainApp.register()
    } else {
      try SMAppService.mainApp.unregister()
    }
  }
}
