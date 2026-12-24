import Capacitor
import PDFKit
import UIKit
import Vision

@objc(LocalPdfOcrPlugin)
class LocalPdfOcrPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LocalPdfOcrPlugin"
    let jsName = "LocalPdfOcr"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognize", returnType: CAPPluginReturnPromise)
    ]

    @objc func recognize(_ call: CAPPluginCall) {
        guard let encoded = call.getString("pdf"),
              let pages = call.getArray("pages", Int.self), !pages.isEmpty,
              encoded.count <= 70 * 1024 * 1024 else {
            call.reject("无法读取扫描版 PDF")
            return
        }
        DispatchQueue.global(qos: .userInitiated).async {
            guard let data = Data(base64Encoded: encoded), data.count <= 50 * 1024 * 1024,
                  let document = PDFDocument(data: data), !document.isLocked,
                  document.pageCount <= 1000,
                  pages.allSatisfy({ $0 > 0 && $0 <= document.pageCount }) else {
                call.reject("无法读取扫描版 PDF，请检查文件是否损坏或受密码保护")
                return
            }
            var recognized: [String] = []
            do {
                for (index, number) in pages.enumerated() {
                    let text = try autoreleasepool { () throws -> String in
                        guard let page = document.page(at: number - 1) else { throw OcrError.invalidPage }
                        let bounds = page.bounds(for: .mediaBox)
                        guard bounds.width > 0, bounds.height > 0 else { throw OcrError.invalidPage }
                        let scale = min(3.0, sqrt(16_000_000 / (bounds.width * bounds.height)))
                        let size = CGSize(width: bounds.width * scale, height: bounds.height * scale)
                        let format = UIGraphicsImageRendererFormat()
                        format.scale = 1
                        format.opaque = true
                        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
                            UIColor.white.setFill()
                            context.fill(CGRect(origin: .zero, size: size))
                            let cg = context.cgContext
                            cg.translateBy(x: 0, y: size.height)
                            cg.scaleBy(x: scale, y: -scale)
                            cg.translateBy(x: -bounds.minX, y: -bounds.minY)
                            page.draw(with: .mediaBox, to: cg)
                        }
                        guard let cgImage = image.cgImage else { throw OcrError.invalidPage }
                        let request = VNRecognizeTextRequest()
                        request.recognitionLevel = .accurate
                        request.usesLanguageCorrection = false
                        let supported = try request.supportedRecognitionLanguages()
                        request.recognitionLanguages = ["en-US", "zh-Hans"].filter { supported.contains($0) }
                        try VNImageRequestHandler(cgImage: cgImage, options: [:]).perform([request])
                        let observations = (request.results ?? []).sorted {
                            let a = $0.boundingBox, b = $1.boundingBox
                            if abs(a.midY - b.midY) > 0.006 { return a.midY > b.midY }
                            return a.minX < b.minX
                        }
                        return observations.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
                    }
                    recognized.append(text)
                    DispatchQueue.main.async {
                        self.notifyListeners("progress", data: ["completed": index + 1, "total": pages.count])
                    }
                }
                call.resolve(["pages": recognized])
            } catch {
                call.reject("扫描文字识别失败，请检查 PDF 后重试")
            }
        }
    }

    private enum OcrError: Error { case invalidPage }
}
