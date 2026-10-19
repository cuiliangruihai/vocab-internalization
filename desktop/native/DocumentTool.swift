import AppKit
import Foundation
import PDFKit
import Vision

enum DocumentError: Error { case invalidArguments, cannotOpen, cannotRender }

func image(_ page: PDFPage) throws -> CGImage {
    let bounds = page.bounds(for: .mediaBox)
    let scale = min(2.5, 4096 / max(bounds.width, bounds.height))
    let thumbnail = page.thumbnail(of: NSSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
    guard let value = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw DocumentError.cannotRender }
    return value
}

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["en-US", "zh-Hans"]
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

func writeImage(_ page: PDFPage, to path: String) throws {
    let representation = NSBitmapImageRep(cgImage: try image(page))
    guard let png = representation.representation(using: .png, properties: [:]) else { throw DocumentError.cannotRender }
    try png.write(to: URL(fileURLWithPath: path), options: .atomic)
}

do {
    let arguments = Array(CommandLine.arguments.dropFirst())
    guard arguments.count >= 2 else { throw DocumentError.invalidArguments }
    let mode = arguments[0]
    if mode == "ocr-image" {
        guard let value = NSImage(contentsOfFile: arguments[1])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw DocumentError.cannotOpen }
        print(try recognize(value))
    } else {
        guard let document = PDFDocument(url: URL(fileURLWithPath: arguments[1])) else { throw DocumentError.cannotOpen }
        if mode == "text" || mode == "ocr" {
            let pages = try (0..<document.pageCount).map { index -> String in
                guard let page = document.page(at: index) else { return "" }
                return mode == "ocr" ? try recognize(image(page)) : (page.string ?? "")
            }
            let data = try JSONSerialization.data(withJSONObject: pages)
            FileHandle.standardOutput.write(data)
        } else if mode == "render-all" && arguments.count == 3 {
            try FileManager.default.createDirectory(atPath: arguments[2], withIntermediateDirectories: true)
            for index in 0..<document.pageCount {
                if let page = document.page(at: index) { try writeImage(page, to: "\(arguments[2])/page-\(index + 1).png") }
            }
            print(document.pageCount)
        } else if mode == "render" && arguments.count == 4, let number = Int(arguments[2]), number > 0,
                  let page = document.page(at: number - 1) {
            try writeImage(page, to: arguments[3])
        } else { throw DocumentError.invalidArguments }
    }
} catch {
    FileHandle.standardError.write(Data("本地文档处理失败\n".utf8))
    exit(1)
}
