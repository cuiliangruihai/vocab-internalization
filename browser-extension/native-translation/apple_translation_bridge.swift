import AppKit
import Combine
import Foundation
import SwiftUI
import Translation
import Darwin

private enum TranslationDirection: String, CaseIterable {
    case englishToChinese
    case chineseToEnglish

    var source: String {
        self == .englishToChinese ? "en" : "zh-Hans"
    }

    var target: String {
        self == .englishToChinese ? "zh-Hans" : "en"
    }
}

private struct PendingTranslations: @unchecked Sendable {
    let texts: [String]
    let continuation: CheckedContinuation<[String], Error>
}

@MainActor
private final class TranslationBridgeModel: ObservableObject {
    @Published private(set) var status = "等待本地翻译请求"

    private let server = LocalSocketServer()
    private var streams: [TranslationDirection: AsyncStream<PendingTranslations>] = [:]
    private var queues: [TranslationDirection: AsyncStream<PendingTranslations>.Continuation] = [:]
    private var activeWorkers = Set<TranslationDirection>()

    init() {
        for direction in TranslationDirection.allCases {
            let pair = AsyncStream<PendingTranslations>.makeStream()
            streams[direction] = pair.stream
            queues[direction] = pair.continuation
        }

        let socketPath = CommandLine.arguments.dropFirst().first ?? ""
        server.start(path: socketPath) { [weak self] request in
            guard let self else { return ["error": "翻译桥接已关闭"] }
            return await self.handle(request)
        }
    }

    func consume(_ direction: TranslationDirection, using session: TranslationSession) async {
        guard activeWorkers.insert(direction).inserted,
              let stream = streams[direction] else { return }
        defer { activeWorkers.remove(direction) }

        for await pending in stream {
            do {
                try await session.prepareTranslation()
                let requests = pending.texts.enumerated().map { index, text in
                    TranslationSession.Request(sourceText: text, clientIdentifier: String(index))
                }
                let responses = try await session.translations(from: requests)
                var translatedByIndex: [Int: String] = [:]
                for response in responses {
                    guard let index = response.clientIdentifier.flatMap(Int.init) else { continue }
                    translatedByIndex[index] = response.targetText
                }
                let translated = pending.texts.indices.compactMap { translatedByIndex[$0] }
                guard translated.count == pending.texts.count else {
                    throw BridgeError.incompleteBatch
                }
                pending.continuation.resume(returning: translated)
                status = "Apple 本机翻译已就绪（\(direction.source) → \(direction.target)）"
            } catch {
                pending.continuation.resume(throwing: error)
                status = "本机翻译暂不可用：\(error.localizedDescription)"
            }
        }
    }

    func workerAppeared(_ direction: TranslationDirection) {
        status = "Apple 翻译会话已启动（\(direction.source) → \(direction.target)）"
    }

    func sessionStarted(_ direction: TranslationDirection) {
        status = "Apple 翻译会话正在处理（\(direction.source) → \(direction.target)）"
    }

    private func handle(_ request: [String: Any]) async -> [String: Any] {
        guard let type = request["type"] as? String else { return ["error": "缺少请求类型"] }
        if type == "health" {
            return [
                "ready": activeWorkers.count == TranslationDirection.allCases.count,
                "provider": "apple-local",
                "active_directions": activeWorkers.map(\.rawValue).sorted(),
                "status": status,
            ]
        }
        guard type == "translate" || type == "translate-batch",
              let source = request["source"] as? String,
              let direction = TranslationDirection.allCases.first(where: {
                  $0.source == source || (source == "zh" && $0 == .chineseToEnglish)
              }) else {
            return ["error": "不支持的本地翻译请求"]
        }

        let texts: [String]
        if type == "translate" {
            guard let text = request["text"] as? String, !text.isEmpty else {
                return ["error": "句子不能为空"]
            }
            texts = [text]
        } else {
            guard let batch = request["texts"] as? [String], !batch.isEmpty,
                  batch.count <= 80, batch.allSatisfy({ !$0.isEmpty }) else {
                return ["error": "本地翻译批次无效"]
            }
            texts = batch
        }

        do {
            let translations = try await translate(texts, direction: direction)
            if type == "translate" { return ["translation": translations[0]] }
            return ["translations": translations]
        } catch {
            return ["error": error.localizedDescription]
        }
    }

    private func translate(_ texts: [String], direction: TranslationDirection) async throws -> [String] {
        guard let queue = queues[direction] else { throw BridgeError.workerUnavailable }
        return try await withCheckedThrowingContinuation { continuation in
            queue.yield(PendingTranslations(texts: texts, continuation: continuation))
        }
    }
}

private enum BridgeError: LocalizedError {
    case incompleteBatch
    case workerUnavailable

    var errorDescription: String? {
        switch self {
        case .incompleteBatch: "Apple 本机翻译没有返回完整结果"
        case .workerUnavailable: "Apple 本机翻译会话尚未启动"
        }
    }
}

private struct TranslationWorker: View {
    @ObservedObject var model: TranslationBridgeModel
    let direction: TranslationDirection
    @State private var configuration: TranslationSession.Configuration

    init(model: TranslationBridgeModel, direction: TranslationDirection) {
        self.model = model
        self.direction = direction
        _configuration = State(initialValue: TranslationSession.Configuration(
            source: Locale.Language(identifier: direction.source),
            target: Locale.Language(identifier: direction.target)
        ))
    }

    var body: some View {
        Text(direction == .englishToChinese ? "英文 → 中文" : "中文 → 英文")
            .font(.caption)
            .foregroundStyle(.secondary)
            .onAppear { model.workerAppeared(direction) }
            .translationTask(configuration) { session in
                model.sessionStarted(direction)
                await model.consume(direction, using: session)
            }
    }
}

private struct TranslationBridgeView: View {
    @ObservedObject var model: TranslationBridgeModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Apple 本机翻译")
                .font(.title2.weight(.semibold))
            Text(model.status)
                .font(.callout)
                .foregroundStyle(.secondary)
            Text("网页句子只通过本机进程处理，不写入翻译缓存或页面记录。首次使用某个语言方向时，macOS 可能会询问是否下载本地语言资源。")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 18) {
                TranslationWorker(model: model, direction: .englishToChinese)
                TranslationWorker(model: model, direction: .chineseToEnglish)
            }
        }
        .padding(22)
        .frame(width: 420)
        .onAppear {
            NSApp.activate(ignoringOtherApps: true)
            NSApp.windows.first?.makeKeyAndOrderFront(nil)
        }
    }
}

@MainActor
private final class TranslationBridgeAppDelegate: NSObject, NSApplicationDelegate {
    private var model: TranslationBridgeModel?
    private var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        let model = TranslationBridgeModel()
        self.model = model
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 460, height: 210),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Apple 本机翻译"
        window.contentView = NSHostingView(rootView: TranslationBridgeView(model: model))
        window.center()
        window.makeKeyAndOrderFront(nil)
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }
}

@main
private struct AppleTranslationBridgeApp: App {
    @NSApplicationDelegateAdaptor(TranslationBridgeAppDelegate.self) private var appDelegate

    var body: some Scene {
        Settings {
            Text("Apple 本机翻译服务在后台窗口中运行。")
                .padding()
        }
    }
}

private final class LocalSocketServer: @unchecked Sendable {
    func start(path: String, responder: @escaping ([String: Any]) async -> [String: Any]) {
        guard !path.isEmpty else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            self.listen(path: path, responder: responder)
        }
    }

    private func listen(path: String, responder: @escaping ([String: Any]) async -> [String: Any]) {
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { return }
        defer { close(descriptor) }

        _ = unlink(path)
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.utf8)
        let pathCapacity = MemoryLayout.size(ofValue: address.sun_path)
        guard pathBytes.count + 1 <= pathCapacity else { return }
        withUnsafeMutablePointer(to: &address.sun_path) { pathPointer in
            let rawPath = UnsafeMutableRawPointer(pathPointer).assumingMemoryBound(to: CChar.self)
            rawPath.initialize(repeating: 0, count: pathCapacity)
            _ = pathBytes.withUnsafeBytes { bytes in
                memcpy(rawPath, bytes.baseAddress!, pathBytes.count)
            }
        }
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)

        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bound == 0, chmod(path, S_IRUSR | S_IWUSR) == 0, Darwin.listen(descriptor, 16) == 0 else {
            _ = unlink(path)
            return
        }

        while true {
            let client = accept(descriptor, nil, nil)
            guard client >= 0 else { continue }
            DispatchQueue.global(qos: .userInitiated).async {
                self.serve(client: client, responder: responder)
            }
        }
    }

    private func serve(client: Int32, responder: @escaping ([String: Any]) async -> [String: Any]) {
        defer { close(client) }
        var requestData = Data()
        var buffer = [UInt8](repeating: 0, count: 16_384)
        while requestData.count <= 1_000_000 {
            let count = buffer.withUnsafeMutableBufferPointer {
                recv(client, $0.baseAddress, $0.count, 0)
            }
            guard count > 0 else { return }
            if let newline = buffer[..<count].firstIndex(of: 10) {
                requestData.append(contentsOf: buffer[..<newline])
                break
            }
            requestData.append(contentsOf: buffer[..<count])
        }

        let request = (try? JSONSerialization.jsonObject(with: requestData)) as? [String: Any] ?? [:]
        let completion = DispatchSemaphore(value: 0)
        let resultBox = ResponseBox()
        Task { @MainActor in
            resultBox.value = await responder(request)
            completion.signal()
        }
        completion.wait()

        let response = resultBox.value ?? ["error": "本机翻译无响应"]
        guard var data = try? JSONSerialization.data(withJSONObject: response) else { return }
        data.append(10)
        data.withUnsafeBytes { bytes in
            guard let baseAddress = bytes.baseAddress else { return }
            _ = send(client, baseAddress, bytes.count, 0)
        }
    }
}

private final class ResponseBox: @unchecked Sendable {
    var value: [String: Any]?
}
