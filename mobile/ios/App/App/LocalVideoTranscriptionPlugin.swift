import AVFoundation
import Capacitor
import whisper

private final class TranscriptionOperation {
    let id: String
    private let lock = NSLock()
    private var stopped = false
    var offset = 0.0
    var span = 0.0
    var duration = 1.0
    var report: ((Double) -> Void)?

    init(id: String) { self.id = id }

    func cancel() {
        lock.lock()
        stopped = true
        lock.unlock()
    }

    var cancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }
}

private enum TranscriptionError: LocalizedError {
    case cancelled, invalidFile, noAudio, decode, model, recognition, noSpeech

    var errorDescription: String? {
        switch self {
        case .cancelled: return "转录已取消"
        case .invalidFile: return "无法读取本机视频，请重新导入"
        case .noAudio: return "视频中没有可读取的音轨，请导入字幕文件"
        case .decode: return "无法解码视频音轨，请选择带有可播放音轨的视频"
        case .model: return "无法加载随应用安装的识别模型，请重新打开应用"
        case .recognition: return "英语音轨识别失败，请重试"
        case .noSpeech: return "没有识别出英语语音，可以选择 SRT 或 VTT 字幕文件"
        }
    }
}

@objc(LocalVideoTranscriptionPlugin)
class LocalVideoTranscriptionPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LocalVideoTranscriptionPlugin"
    let jsName = "LocalVideoTranscription"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "transcribe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "local-video-transcription", qos: .userInitiated)
    private let lock = NSLock()
    private var operations: [String: TranscriptionOperation] = [:]

    @objc func cancel(_ call: CAPPluginCall) {
        lock.lock()
        let operation = operations[call.getString("jobId") ?? ""]
        lock.unlock()
        operation?.cancel()
        call.resolve()
    }

    @objc func transcribe(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let url = URL(string: path), url.isFileURL,
              let id = call.getString("jobId"), UUID(uuidString: id) != nil,
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
              url.resolvingSymlinksInPath().deletingLastPathComponent() == caches.appendingPathComponent("vocab-transcription").resolvingSymlinksInPath() else {
            call.reject(TranscriptionError.invalidFile.localizedDescription)
            return
        }
        let operation = TranscriptionOperation(id: id)
        operation.report = { progress in
            DispatchQueue.main.async {
                self.notifyListeners("progress", data: ["jobId": id, "progress": progress])
            }
        }
        lock.lock()
        operations[id] = operation
        lock.unlock()
        queue.async {
            defer {
                self.lock.lock()
                self.operations.removeValue(forKey: id)
                self.lock.unlock()
            }
            do {
                let sentences = try self.recognize(url, operation: operation)
                call.resolve(["sentences": sentences])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    private func recognize(_ url: URL, operation: TranscriptionOperation) throws -> [[String: Any]] {
        if operation.cancelled { throw TranscriptionError.cancelled }
        operation.report?(0)
        let asset = AVURLAsset(url: url)
        let duration = asset.duration.seconds
        guard duration.isFinite, duration > 0,
              let track = asset.tracks(withMediaType: .audio).first else { throw TranscriptionError.noAudio }
        guard let modelPath = Bundle.main.path(forResource: "ggml-base.en", ofType: "bin") else { throw TranscriptionError.model }
        var contextParams = whisper_context_default_params()
        contextParams.use_gpu = false
        guard let context = whisper_init_from_file_with_params(modelPath, contextParams) else { throw TranscriptionError.model }
        defer { whisper_free(context) }
        operation.duration = duration
        var sentences: [[String: Any]] = []
        var offset = 0.0
        // Keep PCM memory bounded for long videos. Whisper processes its own
        // 30-second windows inside each two-minute decoded section.
        while offset < duration {
            if operation.cancelled { throw TranscriptionError.cancelled }
            let span = min(120, duration - offset)
            let samples = try readSamples(asset, track: track, offset: offset, duration: span, operation: operation)
            operation.offset = offset
            operation.span = span
            if !samples.isEmpty && samples.reduce(0.0, { $0 + Double($1 * $1) }) / Double(samples.count) > 0.00000025 {
                try transcribeSamples(samples, context: context, operation: operation)
                for index in 0..<whisper_full_n_segments(context) {
                    let text = String(cString: whisper_full_get_segment_text(context, index)).trimmingCharacters(in: .whitespacesAndNewlines)
                    let start = max(offset, offset + Double(whisper_full_get_segment_t0(context, index)) / 100)
                    let end = min(duration, offset + span, offset + Double(whisper_full_get_segment_t1(context, index)) / 100)
                    if !text.isEmpty && end > start && whisper_full_get_segment_no_speech_prob(context, index) < 0.6 {
                        sentences.append(["id": "native-\(sentences.count + 1)", "text": text, "start": start, "end": end])
                    }
                }
            }
            offset += span
            operation.report?(offset / duration * 100)
        }
        if operation.cancelled { throw TranscriptionError.cancelled }
        if sentences.isEmpty { throw TranscriptionError.noSpeech }
        return sentences
    }

    private func transcribeSamples(_ samples: [Float], context: OpaquePointer, operation: TranscriptionOperation) throws {
        var params = whisper_full_default_params(WHISPER_SAMPLING_BEAM_SEARCH)
        params.beam_search.beam_size = 5
        params.n_threads = Int32(max(1, min(4, ProcessInfo.processInfo.processorCount - 2)))
        params.print_realtime = false
        params.print_progress = false
        params.print_timestamps = false
        params.print_special = false
        params.translate = false
        params.no_context = true
        params.suppress_nst = true
        params.progress_callback_user_data = Unmanaged.passUnretained(operation).toOpaque()
        params.progress_callback = { _, _, progress, pointer in
            guard let pointer else { return }
            let operation = Unmanaged<TranscriptionOperation>.fromOpaque(pointer).takeUnretainedValue()
            operation.report?((operation.offset + operation.span * Double(progress) / 100) / operation.duration * 100)
        }
        params.abort_callback_user_data = Unmanaged.passUnretained(operation).toOpaque()
        params.abort_callback = { pointer in
            guard let pointer else { return false }
            return Unmanaged<TranscriptionOperation>.fromOpaque(pointer).takeUnretainedValue().cancelled
        }
        let result = "en".withCString { language in
            params.language = language
            return samples.withUnsafeBufferPointer { buffer in
                whisper_full(context, params, buffer.baseAddress, Int32(buffer.count))
            }
        }
        if operation.cancelled { throw TranscriptionError.cancelled }
        if result != 0 { throw TranscriptionError.recognition }
    }

    private func readSamples(_ asset: AVAsset, track: AVAssetTrack, offset: Double, duration: Double, operation: TranscriptionOperation) throws -> [Float] {
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderAudioMixOutput(audioTracks: [track], audioSettings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: 16000,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32,
            AVLinearPCMIsFloatKey: true,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false
        ])
        output.alwaysCopiesSampleData = false
        guard reader.canAdd(output) else { throw TranscriptionError.decode }
        reader.add(output)
        reader.timeRange = CMTimeRange(start: CMTime(seconds: offset, preferredTimescale: 16000), duration: CMTime(seconds: duration, preferredTimescale: 16000))
        guard reader.startReading() else { throw TranscriptionError.decode }
        defer { reader.cancelReading() }
        var samples: [Float] = []
        samples.reserveCapacity(Int(duration * 16000))
        while let buffer = output.copyNextSampleBuffer() {
            if operation.cancelled { throw TranscriptionError.cancelled }
            try autoreleasepool {
                guard let block = CMSampleBufferGetDataBuffer(buffer) else { throw TranscriptionError.decode }
                let length = CMBlockBufferGetDataLength(block)
                guard length % MemoryLayout<Float>.size == 0 else { throw TranscriptionError.decode }
                let previous = samples.count
                samples.append(contentsOf: repeatElement(0, count: length / MemoryLayout<Float>.size))
                let status = samples.withUnsafeMutableBytes { bytes in
                    CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: bytes.baseAddress!.advanced(by: previous * MemoryLayout<Float>.size))
                }
                if status != kCMBlockBufferNoErr { throw TranscriptionError.decode }
                if samples.count > Int((duration + 1) * 16000) { throw TranscriptionError.decode }
            }
        }
        if reader.status == .failed { throw TranscriptionError.decode }
        return samples
    }
}
