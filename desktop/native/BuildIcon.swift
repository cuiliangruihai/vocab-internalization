import AppKit
import Foundation

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
let opaque = CommandLine.arguments.dropFirst(2).contains("--opaque")
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
for (points, scale) in [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)] {
    let pixels = points * scale
    let size = CGFloat(pixels)
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    NSColor.white.setFill()
    if opaque {
        NSBezierPath(rect: NSRect(x: 0, y: 0, width: size, height: size)).fill()
    } else {
        NSBezierPath(roundedRect: NSRect(x: size * 0.05, y: size * 0.05, width: size * 0.9, height: size * 0.9), xRadius: size * 0.2, yRadius: size * 0.2).fill()
    }
    let attributes: [NSAttributedString.Key: Any] = [.font: NSFont(name: "Georgia-Italic", size: size * 0.94)!, .foregroundColor: NSColor(calibratedWhite: 0.125, alpha: 1)]
    ("a" as NSString).draw(at: NSPoint(x: size * 0.2, y: size * 0.025), withAttributes: attributes)
    NSGraphicsContext.restoreGraphicsState()
    let output: NSBitmapImageRep
    if opaque {
        let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: pixels * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.draw(bitmap.cgImage!, in: CGRect(x: 0, y: 0, width: size, height: size))
        output = NSBitmapImageRep(cgImage: context.makeImage()!)
    } else {
        output = bitmap
    }
    let suffix = scale == 2 ? "@2x" : ""
    try output.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent("icon_\(points)x\(points)\(suffix).png"))
}
