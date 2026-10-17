import AppKit
import Foundation
import SwiftUI
import Translation
import Darwin

private enum TranslationDirection: String, CaseIterable {
    case englishToChinese
    case chineseToEnglish

    var source: String { self == .englishToChinese ? "en" : "zh-Hans" }
    var target: String { self == .englishToChinese ? "zh-Hans" : "en" }

    var configuration: TranslationSession.Configuration {
        let source = Locale.Language(identifier: source)
        let target = Locale.Language(identifier: target)
        if #available(macOS 26.4, *) {
            return TranslationSession.Configuration(source: source, target: target, preferredStrategy: .lowLatency)
        }
        return TranslationSession.Configuration(source: source, target: target)
    }

    func makeSession() -> TranslationSession {
        let source = Locale.Language(identifier: source)
        let target = Locale.Language(identifier: target)
        if #available(macOS 26.4, *) {
            return TranslationSession(installedSource: source, target: target, preferredStrategy: .lowLatency)
        }
        return TranslationSession(installedSource: source, target: target)
    }
}

private struct PendingTranslations: @unchecked Sendable {
    let texts: [String]
    let continuation: CheckedContinuation<[String], Error>
}

@MainActor
private final class TranslationBridgeModel {
    private let server = LocalSocketServer()
    private var queues: [TranslationDirection: AsyncStream<PendingTranslations>.Continuation] = [:]
    private let installLanguages: (TranslationDirection) async throws -> Void

    init(installLanguages: @escaping (TranslationDirection) async throws -> Void) {
        self.installLanguages = installLanguages
        for direction in TranslationDirection.allCases {
            let pair = AsyncStream<PendingTranslations>.makeStream()
            queues[direction] = pair.continuation
            Task { await consume(pair.stream, direction: direction) }
        }
        let socketPath = CommandLine.arguments.dropFirst().first ?? ""
        server.start(path: socketPath) { [weak self] request in
            guard let self else { return ["error": "翻译桥接已关闭"] }
            return await self.handle(request)
        }
    }

    private func consume(_ stream: AsyncStream<PendingTranslations>, direction: TranslationDirection) async {
        var session = direction.makeSession()
        for await pending in stream {
            do {
                if !(await session.isReady) {
                    // Direct sessions cannot request downloads. Show UI only to install
                    // languages, then return to a fresh background session.
                    try await installLanguages(direction)
                    session = direction.makeSession()
                }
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
                guard translated.count == pending.texts.count else { throw BridgeError.incompleteBatch }
                pending.continuation.resume(returning: translated)
            } catch {
                pending.continuation.resume(throwing: error)
            }
        }
    }

    private func handle(_ request: [String: Any]) async -> [String: Any] {
        guard let type = request["type"] as? String else { return ["error": "缺少请求类型"] }
        if type == "health" {
            return [
                "ready": true, "provider": "apple-local", "mode": "background", "bridge_version": 2,
                "visible_windows": NSApp.windows.filter { $0.isVisible }.count,
            ]
        }
        if type == "shutdown" {
            // Allow the socket response to be sent before stopping the app.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }
            return ["stopping": true]
        }
        guard type == "translate" || type == "translate-batch",
              let source = request["source"] as? String,
              let direction = TranslationDirection.allCases.first(where: {
                  $0.source == source || (source == "zh" && $0 == .chineseToEnglish)
              }) else { return ["error": "不支持的本地翻译请求"] }
        let texts: [String]
        if type == "translate" {
            guard let text = request["text"] as? String, !text.isEmpty else { return ["error": "句子不能为空"] }
            texts = [text]
        } else {
            guard let batch = request["texts"] as? [String], !batch.isEmpty,
                  batch.count <= 80, batch.allSatisfy({ !$0.isEmpty }) else {
                return ["error": "本地翻译批次无效"]
            }
            texts = batch
        }
        do {
            guard let queue = queues[direction] else { throw BridgeError.workerUnavailable }
            let translations: [String] = try await withCheckedThrowingContinuation { continuation in
                queue.yield(PendingTranslations(texts: texts, continuation: continuation))
            }
            if type == "translate" { return ["translation": translations[0]] }
            return ["translations": translations]
        } catch { return ["error": error.localizedDescription] }
    }
}

private enum BridgeError: LocalizedError {
    case incompleteBatch
    case workerUnavailable
    case downloadCancelled

    var errorDescription: String? {
        switch self {
        case .incompleteBatch: "Apple 本机翻译没有返回完整结果"
        case .workerUnavailable: "Apple 本机翻译会话尚未启动"
        case .downloadCancelled: "语言包安装已取消，可重试翻译以重新安装"
        }
    }
}

private struct LanguageDownloadView: View {
    let direction: TranslationDirection
    let completion: (Result<Void, Error>) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("安装本机翻译语言包").font(.title2.weight(.semibold))
            Text("请允许 macOS 下载中英翻译语言包。安装完成后，此窗口会自动关闭，后续翻译在后台运行。")
                .font(.callout)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(22)
        .frame(width: 420)
        .translationTask(direction.configuration) { session in
            do {
                try await session.prepareTranslation()
                completion(.success(()))
            } catch { completion(.failure(error)) }
        }
    }
}

@MainActor
private final class TranslationBridgeAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var model: TranslationBridgeModel?
    private var window: NSWindow?
    private var pendingDownload: CheckedContinuation<Void, Error>?
    // A second direction waits for the current installer instead of replacing it.
    private var downloadTask: Task<Void, Error>?
    private var downloadID: UUID?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        model = TranslationBridgeModel { [weak self] direction in
            guard let self else { throw BridgeError.workerUnavailable }
            try await self.installLanguages(direction)
        }
    }

    private func installLanguages(_ direction: TranslationDirection) async throws {
        if let task = downloadTask {
            try await task.value
            // The other direction may still need its own language pairing.
            if await direction.makeSession().isReady { return }
        }
        let id = UUID()
        downloadID = id
        let task = Task { @MainActor in
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                pendingDownload = continuation
                let window = NSWindow(
                    contentRect: NSRect(x: 0, y: 0, width: 460, height: 180),
                    styleMask: [.titled, .closable], backing: .buffered, defer: false
                )
                window.isReleasedWhenClosed = false
                window.title = "安装本机翻译语言包"
                window.delegate = self
                window.contentView = NSHostingView(rootView: LanguageDownloadView(direction: direction) { [weak self] result in
                    self?.finishDownload(result, id: id)
                })
                self.window = window
                window.center()
                window.makeKeyAndOrderFront(nil)
                NSApp.activate(ignoringOtherApps: true)
            }
        }
        downloadTask = task
        defer {
            if downloadID == id {
                downloadTask = nil
                downloadID = nil
            }
        }
        try await task.value
    }

    private func finishDownload(_ result: Result<Void, Error>, id: UUID) {
        guard downloadID == id, let continuation = pendingDownload else { return }
        pendingDownload = nil
        window?.delegate = nil
        window?.close()
        window = nil
        continuation.resume(with: result)
    }

    func windowWillClose(_ notification: Notification) {
        if let id = downloadID { finishDownload(.failure(BridgeError.downloadCancelled), id: id) }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

@main
private struct AppleTranslationBridgeApp: App {
    @NSApplicationDelegateAdaptor(TranslationBridgeAppDelegate.self) private var appDelegate
    var body: some Scene {
        Settings { EmptyView() }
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
