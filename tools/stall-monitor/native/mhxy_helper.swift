import Foundation
import AppKit
import CoreGraphics
import ApplicationServices
import ImageIO
import Vision

let HELPER_VERSION = "1.1.0"

// MARK: - JSON Helpers

func sanitizeFloat(_ v: Double) -> Double {
    return v.isFinite ? v : 0.0
}

func round4(_ v: Double) -> Double {
    return (sanitizeFloat(v) * 10000.0).rounded() / 10000.0
}

func round2(_ v: Double) -> Double {
    return (sanitizeFloat(v) * 100.0).rounded() / 100.0
}

func emitJSON(_ dict: [String: Any]) {
    do {
        let data = try JSONSerialization.data(withJSONObject: dict, options: [])
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([0x0A]))
        fflush(stdout)
    } catch {
        let fallback = "{\"ok\":false,\"error\":\"Failed to serialize response\",\"code\":\"serialization_error\"}\n"
        if let d = fallback.data(using: .utf8) {
            FileHandle.standardOutput.write(d)
            fflush(stdout)
        }
    }
}

func okResponse(_ payload: [String: Any] = [:]) -> [String: Any] {
    var out = payload
    out["ok"] = true
    return out
}

func errResponse(_ message: String, code: String) -> [String: Any] {
    return [
        "ok": false,
        "error": message,
        "code": code,
    ]
}

func asDouble(_ value: Any?, default def: Double? = nil) -> Double? {
    if let d = value as? Double { return d }
    if let i = value as? Int { return Double(i) }
    if let n = value as? NSNumber { return n.doubleValue }
    return def
}

func asInt(_ value: Any?, default def: Int? = nil) -> Int? {
    if let i = value as? Int { return i }
    if let d = value as? Double { return Int(d) }
    if let n = value as? NSNumber { return n.intValue }
    return def
}

func asString(_ value: Any?, default def: String = "") -> String {
    if let s = value as? String { return s }
    return def
}

// MARK: - Window, Screen & AX Utilities

struct WindowRecord {
    let windowId: Int
    let pid: pid_t
    let owner: String
    let title: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let isOnscreen: Bool
    let isMinimized: Bool
    let scale: Double
}

func liveFrontmostApp() -> (pid: Int, bundleId: String, name: String) {
    // Query AX system-wide focused application first (always live in CLI daemons without stale NSWorkspace cache).
    let sysWide = AXUIElementCreateSystemWide()
    var focusedRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(sysWide, kAXFocusedApplicationAttribute as CFString, &focusedRef) == .success,
       let focusedEl = focusedRef,
       CFGetTypeID(focusedEl) == AXUIElementGetTypeID() {
        var pid: pid_t = 0
        if AXUIElementGetPid(focusedEl as! AXUIElement, &pid) == .success && pid > 0 {
            if let app = NSRunningApplication(processIdentifier: pid) {
                return (Int(pid), app.bundleIdentifier ?? "", app.localizedName ?? "")
            }
            return (Int(pid), "", "")
        }
    }
    // Fallback: pump RunLoop briefly and query NSWorkspace
    RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.01))
    if let app = NSWorkspace.shared.frontmostApplication {
        return (Int(app.processIdentifier), app.bundleIdentifier ?? "", app.localizedName ?? "")
    }
    return (0, "", "")
}

func isScreenLocked() -> Bool {
    guard let dict = CGSessionCopyCurrentDictionary() as? [String: Any] else {
        return false
    }
    if let b = dict["CGSSessionScreenIsLocked"] as? Bool {
        return b
    }
    if let n = dict["CGSSessionScreenIsLocked"] as? NSNumber {
        return n.intValue != 0
    }
    return false
}

func backingScaleForWindow(x: Double, y: Double, w: Double, h: Double) -> Double {
    let screens = NSScreen.screens
    guard let primary = screens.first else {
        return Double(NSScreen.main?.backingScaleFactor ?? 2.0)
    }
    let primaryH = Double(primary.frame.height)
    let cx = x + w * 0.5
    // Convert CG top-left Y to AppKit bottom-left Y
    let cy = primaryH - (y + h * 0.5)
    let pt = NSPoint(x: cx, y: cy)
    for scr in screens {
        if scr.frame.contains(pt) {
            return Double(scr.backingScaleFactor)
        }
    }
    return Double(primary.backingScaleFactor)
}

func axAttribute(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var val: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    return err == .success ? val : nil
}

func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    guard let val = axAttribute(el, attr) else { return nil }
    if let b = val as? Bool { return b }
    if let n = val as? NSNumber { return n.boolValue }
    return nil
}

func isWindowMinimizedAX(pid: pid_t, title: String) -> Bool {
    let appEl = AXUIElementCreateApplication(pid)
    guard let wins = axAttribute(appEl, kAXWindowsAttribute) as? [AXUIElement], !wins.isEmpty else {
        return false
    }
    if !title.isEmpty {
        for w in wins {
            let wt = (axAttribute(w, kAXTitleAttribute) as? String) ?? ""
            if wt == title {
                return axBool(w, kAXMinimizedAttribute) ?? false
            }
        }
    }
    return axBool(wins[0], kAXMinimizedAttribute) ?? false
}

func unminimizeAndRaiseAX(pid: pid_t) {
    let appEl = AXUIElementCreateApplication(pid)
    if let wins = axAttribute(appEl, kAXWindowsAttribute) as? [AXUIElement], !wins.isEmpty {
        for w in wins {
            if axBool(w, kAXMinimizedAttribute) == true {
                _ = AXUIElementSetAttributeValue(w, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
            }
        }
        _ = AXUIElementSetAttributeValue(wins[0], kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementPerformAction(wins[0], kAXRaiseAction as CFString)
    }
    _ = AXUIElementSetAttributeValue(appEl, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
}

func runSubprocessQuiet(_ executablePath: String, arguments: [String]) -> Int32 {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: executablePath)
    proc.arguments = arguments
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = FileHandle.nullDevice
    do {
        try proc.run()
        proc.waitUntilExit()
        return proc.terminationStatus
    } catch {
        return -1
    }
}

func forceActivateApplication(_ app: NSRunningApplication, waitMs: Int) -> Bool {
    let pid = app.processIdentifier
    let pidInt = Int(pid)

    unminimizeAndRaiseAX(pid: pid)
    if app.isHidden {
        _ = app.unhide()
    }
    // Combine .activateAllWindows (1<<0) and activateIgnoringOtherApps (1<<1) via rawValue
    // so activation works reliably from background CLI/LaunchAgent on macOS 14+/26 without deprecation warnings.
    let opts = NSApplication.ActivationOptions(rawValue: (1 << 0) | (1 << 1))
    _ = app.activate(options: opts)
    if waitMs > 0 {
        Thread.sleep(forTimeInterval: Double(waitMs) / 1000.0)
    }
    if liveFrontmostApp().pid == pidInt {
        return true
    }

    // Fallback 1: System Events AX frontmost by unix id
    let script = """
    on run argv
        set targetPid to (item 1 of argv) as integer
        tell application "System Events"
            set frontmost of first process whose unix id is targetPid to true
        end tell
    end run
    """
    _ = runSubprocessQuiet("/usr/bin/osascript", arguments: ["-e", script, "--", String(pidInt)])
    Thread.sleep(forTimeInterval: 0.25)
    if liveFrontmostApp().pid == pidInt {
        return true
    }

    // Fallback 2: `open -b <bundleId>` for already-running app
    if let bid = app.bundleIdentifier, !bid.isEmpty {
        _ = runSubprocessQuiet("/usr/bin/open", arguments: ["-b", bid])
        Thread.sleep(forTimeInterval: 0.25)
        if liveFrontmostApp().pid == pidInt {
            return true
        }
    }

    return liveFrontmostApp().pid == pidInt
}

func queryLargestWindow(pidFilter: pid_t? = nil, bundleId: String = "", ownerFallback: String = "") -> WindowRecord? {
    guard let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }

    var bundleCache: [pid_t: String] = [:]
    func bundleForPid(_ pid: pid_t) -> String {
        if let cached = bundleCache[pid] { return cached }
        let bid = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        bundleCache[pid] = bid
        return bid
    }

    struct Candidate {
        let wid: Int
        let pid: pid_t
        let owner: String
        let title: String
        let x: Double
        let y: Double
        let w: Double
        let h: Double
        let isOnscreen: Bool
        let area: Double
        let exactMatch: Bool
    }

    var candidates: [Candidate] = []
    for item in list {
        let layer = asInt(item[kCGWindowLayer as String], default: -1) ?? -1
        if layer != 0 { continue }
        guard let wid = asInt(item[kCGWindowNumber as String]),
              let pidInt = asInt(item[kCGWindowOwnerPID as String]),
              let bounds = item[kCGWindowBounds as String] as? [String: Any],
              let x = asDouble(bounds["X"]),
              let y = asDouble(bounds["Y"]),
              let w = asDouble(bounds["Width"]),
              let h = asDouble(bounds["Height"]) else {
            continue
        }
        // Filter out thin helper/menubar strips and 1x1 dummy windows
        if w < 150.0 || h < 120.0 { continue }

        let pid = pid_t(pidInt)
        let owner = asString(item[kCGWindowOwnerName as String])
        let title = asString(item[kCGWindowName as String])
        let isOnscreen = (item[kCGWindowIsOnscreen as String] as? Bool)
            ?? ((item[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false)

        var matched = false
        var exact = false
        if let pf = pidFilter {
            if pid == pf {
                matched = true
                exact = !title.isEmpty
            }
        } else {
            if !bundleId.isEmpty && bundleForPid(pid) == bundleId {
                matched = true
                exact = true
            } else if !ownerFallback.isEmpty {
                if owner == ownerFallback || title == ownerFallback {
                    matched = true
                    exact = true
                } else if owner.contains(ownerFallback) || title.contains(ownerFallback) {
                    matched = true
                    exact = false
                }
            }
        }
        if !matched { continue }

        candidates.append(Candidate(
            wid: wid, pid: pid, owner: owner, title: title,
            x: x, y: y, w: w, h: h,
            isOnscreen: isOnscreen, area: w * h, exactMatch: exact
        ))
    }

    guard !candidates.isEmpty else { return nil }

    // Prefer largest area; break ties by exact match, onscreen, non-empty title
    candidates.sort { a, b in
        if a.exactMatch != b.exactMatch { return a.exactMatch }
        if a.isOnscreen != b.isOnscreen && abs(a.area - b.area) < 50000.0 {
            return a.isOnscreen
        }
        if a.area != b.area { return a.area > b.area }
        return !a.title.isEmpty && b.title.isEmpty
    }

    let best = candidates[0]
    let minimized = isWindowMinimizedAX(pid: best.pid, title: best.title)
    let scale = backingScaleForWindow(x: best.x, y: best.y, w: best.w, h: best.h)
    return WindowRecord(
        windowId: best.wid,
        pid: best.pid,
        owner: best.owner,
        title: best.title,
        x: best.x, y: best.y, w: best.w, h: best.h,
        isOnscreen: best.isOnscreen,
        isMinimized: minimized,
        scale: scale
    )
}

// MARK: - Image, Vision OCR & Pixel Sampling

func loadCGImage(path: String) -> (image: CGImage, width: Int, height: Int)? {
    let url = URL(fileURLWithPath: path)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        return nil
    }
    return (img, img.width, img.height)
}

struct NormRect {
    let name: String
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

func parseNormRects(_ raw: Any?) -> [NormRect] {
    guard let arr = raw as? [[String: Any]] else { return [] }
    var out: [NormRect] = []
    for (idx, item) in arr.enumerated() {
        let name = asString(item["name"], default: "r\(idx)")
        guard let x = asDouble(item["x"]),
              let y = asDouble(item["y"]),
              let w = asDouble(item["w"]),
              let h = asDouble(item["h"]) else {
            continue
        }
        out.append(NormRect(name: name, x: x, y: y, w: w, h: h))
    }
    return out
}

func runOCR(on fullImg: CGImage, rois: [NormRect]) throws -> [String: [[String: Any]]] {
    let imgW = Double(fullImg.width)
    let imgH = Double(fullImg.height)
    var results: [String: [[String: Any]]] = [:]

    for roi in rois {
        let clampedX = max(0.0, min(1.0, roi.x))
        let clampedY = max(0.0, min(1.0, roi.y))
        let clampedW = max(0.0, min(1.0 - clampedX, roi.w))
        let clampedH = max(0.0, min(1.0 - clampedY, roi.h))

        let px = Int((clampedX * imgW).rounded(.down))
        let py = Int((clampedY * imgH).rounded(.down))
        let pw = max(1, min(fullImg.width - px, Int((clampedW * imgW).rounded())))
        let ph = max(1, min(fullImg.height - py, Int((clampedH * imgH).rounded())))

        let isFull = (px == 0 && py == 0 && pw == fullImg.width && ph == fullImg.height)
        let targetImg: CGImage
        if isFull {
            targetImg = fullImg
        } else {
            guard let cropped = fullImg.cropping(to: CGRect(x: px, y: py, width: pw, height: ph)) else {
                results[roi.name] = []
                continue
            }
            targetImg = cropped
        }

        let actualX = Double(px) / imgW
        let actualY = Double(py) / imgH
        let actualW = Double(targetImg.width) / imgW
        let actualH = Double(targetImg.height) / imgH

        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.recognitionLanguages = ["zh-Hans", "en-US"]
        req.usesLanguageCorrection = false

        let handler = VNImageRequestHandler(cgImage: targetImg, options: [:])
        try handler.perform([req])

        struct ObsItem {
            let text: String
            let confidence: Double
            let x: Double
            let y: Double
            let w: Double
            let h: Double
        }

        var items: [ObsItem] = []
        for obs in req.results ?? [] {
            guard let top = obs.topCandidates(1).first else { continue }
            let b = obs.boundingBox
            // Convert Vision ROI bottom-left normalized box -> full-image top-left normalized box
            let nx = actualX + Double(b.minX) * actualW
            let ny = actualY + (1.0 - Double(b.maxY)) * actualH
            let nw = Double(b.width) * actualW
            let nh = Double(b.height) * actualH
            items.append(ObsItem(
                text: top.string,
                confidence: Double(top.confidence),
                x: nx, y: ny, w: nw, h: nh
            ))
        }

        // Sort top-to-bottom (group lines within 1.4% of full image height), then left-to-right
        items.sort { a, b in
            if abs(a.y - b.y) > 0.014 { return a.y < b.y }
            return a.x < b.x
        }

        results[roi.name] = items.map { it in
            [
                "text": it.text,
                "confidence": round4(it.confidence),
                "box": [
                    "x": round4(it.x),
                    "y": round4(it.y),
                    "w": round4(it.w),
                    "h": round4(it.h),
                ],
            ]
        }
    }

    return results
}

func samplePixels(on fullImg: CGImage, regions: [NormRect]) -> [String: [String: Double]]? {
    let width = fullImg.width
    let height = fullImg.height
    let bytesPerPixel = 4
    let bytesPerRow = width * bytesPerPixel
    var buffer = [UInt8](repeating: 0, count: height * bytesPerRow)

    // Render into 8-bit sRGB RGBA bitmap.
    // Note: In CGContext bitmap memory, row 0 is the TOP of the image (y=0 in top-left coords).
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: &buffer,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
          ) else {
        return nil
    }
    ctx.draw(fullImg, in: CGRect(x: 0, y: 0, width: width, height: height))

    var output: [String: [String: Double]] = [:]
    let imgW = Double(width)
    let imgH = Double(height)

    for reg in regions {
        let clampedX = max(0.0, min(1.0, reg.x))
        let clampedY = max(0.0, min(1.0, reg.y))
        let clampedW = max(0.0, min(1.0 - clampedX, reg.w))
        let clampedH = max(0.0, min(1.0 - clampedY, reg.h))

        let x0 = min(width - 1, max(0, Int((clampedX * imgW).rounded(.down))))
        let y0 = min(height - 1, max(0, Int((clampedY * imgH).rounded(.down))))
        let x1 = min(width, max(x0 + 1, Int(((clampedX + clampedW) * imgW).rounded())))
        let y1 = min(height, max(y0 + 1, Int(((clampedY + clampedH) * imgH).rounded())))

        var sumR = 0.0, sumG = 0.0, sumB = 0.0, sumL = 0.0
        var sumR2 = 0.0, sumG2 = 0.0, sumB2 = 0.0, sumL2 = 0.0
        var count = 0

        buffer.withUnsafeBufferPointer { ptr in
            guard let base = ptr.baseAddress else { return }
            for row in y0..<y1 {
                let rowOff = row * bytesPerRow
                for col in x0..<x1 {
                    let off = rowOff + col * 4
                    let r = Double(base[off])
                    let g = Double(base[off + 1])
                    let b = Double(base[off + 2])
                    let luma = 0.299 * r + 0.587 * g + 0.114 * b
                    sumR += r; sumG += g; sumB += b; sumL += luma
                    sumR2 += r * r; sumG2 += g * g; sumB2 += b * b; sumL2 += luma * luma
                    count += 1
                }
            }
        }

        let n = Double(max(1, count))
        let meanR = sumR / n
        let meanG = sumG / n
        let meanB = sumB / n
        let meanL = sumL / n

        let varR = max(0.0, (sumR2 / n) - meanR * meanR)
        let varG = max(0.0, (sumG2 / n) - meanG * meanG)
        let varB = max(0.0, (sumB2 / n) - meanB * meanB)
        let varL = max(0.0, (sumL2 / n) - meanL * meanL)

        // RMS std across RGB channels
        let stdRGB = sqrt((varR + varG + varB) / 3.0)
        let stdLuma = sqrt(varL)

        output[reg.name] = [
            "mean_r": round2(meanR),
            "mean_g": round2(meanG),
            "mean_b": round2(meanB),
            "std_rgb": round2(stdRGB),
            "std_luma": round2(stdLuma),
        ]
    }

    return output
}

struct CloseButtonCandidate {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let cx: Double
    let cy: Double
    let score: Double
    let style: String
}

func detectCloseButtons(on fullImg: CGImage) -> [[String: Any]] {
    let srcW = fullImg.width
    let srcH = fullImg.height
    guard srcW >= 64 && srcH >= 64 else { return [] }

    let tw = min(srcW, 640)
    let th = max(1, Int((Double(srcH) * Double(tw) / Double(srcW)).rounded()))
    let bytesPerRow = tw * 4
    var buffer = [UInt8](repeating: 0, count: th * bytesPerRow)

    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: &buffer,
            width: tw,
            height: th,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
          ) else {
        return []
    }
    ctx.interpolationQuality = .medium
    ctx.draw(fullImg, in: CGRect(x: 0, y: 0, width: tw, height: th))

    let totalPixels = tw * th
    var lumaArr = [Double](repeating: 0.0, count: totalPixels)
    var redMask = [UInt8](repeating: 0, count: totalPixels)
    var lightMask = [UInt8](repeating: 0, count: totalPixels)
    var brightMask = [UInt8](repeating: 0, count: totalPixels)

    let minY = max(0, Int((Double(th) * 0.055).rounded(.down)))
    let maxY = min(th, Int((Double(th) * 0.94).rounded(.up)))

    buffer.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return }
        for y in minY..<maxY {
            let rowOff = y * bytesPerRow
            let pRow = y * tw
            for x in 0..<tw {
                let off = rowOff + x * 4
                let r = Int(base[off])
                let g = Int(base[off + 1])
                let b = Int(base[off + 2])
                let luma = 0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)
                let idx = pRow + x
                lumaArr[idx] = luma

                if r >= 130 && (r - g) >= 48 && (r - b) >= 48 && g <= 145 && b <= 145 {
                    redMask[idx] = 1
                }
                let maxC = max(r, max(g, b))
                let minC = min(r, min(g, b))
                let sat = maxC - minC
                if luma >= 165.0 && sat <= 120 {
                    lightMask[idx] = 1
                }
                if luma >= 205.0 && sat <= 130 {
                    brightMask[idx] = 1
                }
            }
        }
    }

    func zoneStats(
        mask: [UInt8],
        bx0: Int, by0: Int, bw: Int, bh: Int,
        fx0: Double, fy0: Double, fx1: Double, fy1: Double
    ) -> (maskRatio: Double, meanLuma: Double) {
        let zx0 = max(0, min(tw - 1, bx0 + Int((fx0 * Double(bw)).rounded(.down))))
        let zy0 = max(0, min(th - 1, by0 + Int((fy0 * Double(bh)).rounded(.down))))
        let zx1 = max(zx0 + 1, min(tw, bx0 + Int((fx1 * Double(bw)).rounded(.up))))
        let zy1 = max(zy0 + 1, min(th, by0 + Int((fy1 * Double(bh)).rounded(.up))))
        var hits = 0
        var sumL = 0.0
        var cnt = 0
        for yy in zy0..<zy1 {
            let row = yy * tw
            for xx in zx0..<zx1 {
                let idx = row + xx
                if mask[idx] != 0 { hits += 1 }
                sumL += lumaArr[idx]
                cnt += 1
            }
        }
        let n = Double(max(1, cnt))
        return (Double(hits) / n, sumL / n)
    }

    func outerRingStats(mask: [UInt8], bx0: Int, by0: Int, bx1: Int, by1: Int) -> (maskRatio: Double, meanLuma: Double) {
        let bw = bx1 - bx0 + 1
        let bh = by1 - by0 + 1
        let padX = max(2, Int((Double(bw) * 0.30).rounded()))
        let padY = max(2, Int((Double(bh) * 0.30).rounded()))
        let ox0 = max(0, bx0 - padX)
        let oy0 = max(minY, by0 - padY)
        let ox1 = min(tw - 1, bx1 + padX)
        let oy1 = min(maxY - 1, by1 + padY)
        var hits = 0
        var sumL = 0.0
        var cnt = 0
        for yy in oy0...oy1 {
            let row = yy * tw
            for xx in ox0...ox1 {
                if xx >= bx0 && xx <= bx1 && yy >= by0 && yy <= by1 { continue }
                let idx = row + xx
                if mask[idx] != 0 { hits += 1 }
                sumL += lumaArr[idx]
                cnt += 1
            }
        }
        let n = Double(max(1, cnt))
        return (Double(hits) / n, sumL / n)
    }

    enum CloseContrastMode {
        case redIsolated
        case lightOnDark
        case brightGlowing
    }

    func scanMask(
        _ mask: [UInt8],
        style: String,
        minNW: Double, maxNW: Double,
        minNH: Double, maxNH: Double,
        mode: CloseContrastMode,
        minScore: Double
    ) -> [CloseButtonCandidate] {
        var visited = [UInt8](repeating: 0, count: totalPixels)
        var queue = [Int]()
        queue.reserveCapacity(512)
        var found: [CloseButtonCandidate] = []

        for y in minY..<maxY {
            let row = y * tw
            for x in 0..<tw {
                let startIdx = row + x
                if mask[startIdx] == 0 || visited[startIdx] != 0 { continue }

                visited[startIdx] = 1
                queue.removeAll(keepingCapacity: true)
                queue.append(startIdx)
                var head = 0
                var bx0 = x, bx1 = x, by0 = y, by1 = y
                var count = 0

                while head < queue.count {
                    let cur = queue[head]
                    head += 1
                    count += 1
                    let cx = cur % tw
                    let cy = cur / tw
                    if cx < bx0 { bx0 = cx }
                    if cx > bx1 { bx1 = cx }
                    if cy < by0 { by0 = cy }
                    if cy > by1 { by1 = cy }

                    let nyMin = max(minY, cy - 1)
                    let nyMax = min(maxY - 1, cy + 1)
                    let nxMin = max(0, cx - 1)
                    let nxMax = min(tw - 1, cx + 1)
                    for ny in nyMin...nyMax {
                        let nrow = ny * tw
                        for nx in nxMin...nxMax {
                            let nidx = nrow + nx
                            if mask[nidx] != 0 && visited[nidx] == 0 {
                                visited[nidx] = 1
                                queue.append(nidx)
                            }
                        }
                    }
                }

                let bw = bx1 - bx0 + 1
                let bh = by1 - by0 + 1
                let minDim = (mode == .brightGlowing) ? 6 : 5
                if bw < minDim || bh < minDim { continue }

                let nw = Double(bw) / Double(tw)
                let nh = Double(bh) / Double(th)
                if nw < minNW || nw > maxNW || nh < minNH || nh > maxNH { continue }

                let aspect = Double(bw) / Double(bh)
                if aspect < 0.72 || aspect > 1.38 { continue }

                let fill = Double(count) / Double(bw * bh)
                if fill < 0.22 || fill > 0.78 { continue }

                let center = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.36, fy0: 0.36, fx1: 0.64, fy1: 0.64)
                let minCenterRatio = (mode == .brightGlowing) ? 0.55 : 0.50
                if center.maskRatio < minCenterRatio { continue }

                let tl = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.04, fy0: 0.04, fx1: 0.34, fy1: 0.34)
                let tr = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.66, fy0: 0.04, fx1: 0.96, fy1: 0.34)
                let bl = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.04, fy0: 0.66, fx1: 0.34, fy1: 0.96)
                let br = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.66, fy0: 0.66, fx1: 0.96, fy1: 0.96)

                let minDiag = min(min(tl.maskRatio, tr.maskRatio), min(bl.maskRatio, br.maskRatio))
                let meanDiag = (tl.maskRatio + tr.maskRatio + bl.maskRatio + br.maskRatio) * 0.25
                let meanDiagLuma = (tl.meanLuma + tr.meanLuma + bl.meanLuma + br.meanLuma) * 0.25
                let reqMinDiag = (mode == .brightGlowing) ? 0.35 : 0.30
                let reqMeanDiag = (mode == .brightGlowing) ? 0.50 : 0.45
                if minDiag < reqMinDiag || meanDiag < reqMeanDiag { continue }

                // Sample the 4 outer cardinal V-notches between the thick diagonal arms of an 'X'
                let topC = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.38, fy0: 0.00, fx1: 0.62, fy1: 0.17)
                let botC = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.38, fy0: 0.83, fx1: 0.62, fy1: 1.00)
                let leftC = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.00, fy0: 0.38, fx1: 0.17, fy1: 0.62)
                let rightC = zoneStats(mask: mask, bx0: bx0, by0: by0, bw: bw, bh: bh, fx0: 0.83, fy0: 0.38, fx1: 1.00, fy1: 0.62)

                let maxCard = max(max(topC.maskRatio, botC.maskRatio), max(leftC.maskRatio, rightC.maskRatio))
                let meanCard = (topC.maskRatio + botC.maskRatio + leftC.maskRatio + rightC.maskRatio) * 0.25
                let maxCardLuma = max(max(topC.meanLuma, botC.meanLuma), max(leftC.meanLuma, rightC.meanLuma))
                let meanCardLuma = (topC.meanLuma + botC.meanLuma + leftC.meanLuma + rightC.meanLuma) * 0.25

                let reqMaxCard = (mode == .brightGlowing) ? 0.28 : 0.30
                let reqMeanCard = (mode == .brightGlowing) ? 0.20 : 0.22
                let reqDiagCardGap = (mode == .brightGlowing) ? 0.48 : 0.45
                if maxCard > reqMaxCard || meanCard > reqMeanCard { continue }
                if (meanDiag - meanCard) < reqDiagCardGap { continue }

                switch mode {
                case .lightOnDark:
                    if meanDiagLuma < 155.0 || maxCardLuma > 125.0 || meanCardLuma > 105.0 { continue }
                    if (meanDiagLuma - meanCardLuma) < 75.0 { continue }
                case .redIsolated:
                    // Reject cutouts inside massive red regions
                    let outer = outerRingStats(mask: mask, bx0: bx0, by0: by0, bx1: bx1, by1: by1)
                    if outer.maskRatio > 0.28 { continue }
                case .brightGlowing:
                    // Standalone glowing white/cream 'X' on colorful/bright event splash backdrops
                    if center.meanLuma < 210.0 || meanDiagLuma < 190.0 { continue }
                    if (center.meanLuma - meanCardLuma) < 50.0 || (meanDiagLuma - meanCardLuma) < 40.0 { continue }
                    let outer = outerRingStats(mask: mask, bx0: bx0, by0: by0, bx1: bx1, by1: by1)
                    if outer.maskRatio > 0.22 || (center.meanLuma - outer.meanLuma) < 40.0 { continue }
                }

                let score = min(1.0, max(0.0, 0.45 * meanDiag + 0.35 * (1.0 - meanCard) + 0.20 * center.maskRatio))
                if score < minScore { continue }

                let nx = Double(bx0) / Double(tw)
                let ny = Double(by0) / Double(th)
                found.append(CloseButtonCandidate(
                    x: nx,
                    y: ny,
                    w: nw,
                    h: nh,
                    cx: nx + nw * 0.5,
                    cy: ny + nh * 0.5,
                    score: score,
                    style: style
                ))
            }
        }
        return found
    }

    var all = scanMask(
        redMask,
        style: "red_x",
        minNW: 0.011, maxNW: 0.050,
        minNH: 0.014, maxNH: 0.070,
        mode: .redIsolated,
        minScore: 0.68
    )
    all.append(contentsOf: scanMask(
        lightMask,
        style: "light_x_on_dark",
        minNW: 0.008, maxNW: 0.042,
        minNH: 0.011, maxNH: 0.058,
        mode: .lightOnDark,
        minScore: 0.70
    ))
    all.append(contentsOf: scanMask(
        brightMask,
        style: "bright_x",
        minNW: 0.013, maxNW: 0.055,
        minNH: 0.017, maxNH: 0.075,
        mode: .brightGlowing,
        minScore: 0.72
    ))

    func stylePriority(_ style: String) -> Double {
        switch style {
        case "red_x": return 0.06
        case "light_x_on_dark": return 0.03
        default: return 0.0
        }
    }

    // Sort strongest first (prefer red_x > light_x_on_dark > bright_x when overlapping)
    all.sort { a, b in
        let aEff = a.score + stylePriority(a.style)
        let bEff = b.score + stylePriority(b.style)
        if abs(aEff - bEff) > 0.005 { return aEff > bEff }
        return a.cy < b.cy
    }

    // Deduplicate overlapping detections within 0.025 normalized distance
    var kept: [CloseButtonCandidate] = []
    for cand in all {
        let dup = kept.contains { prev in
            hypot(prev.cx - cand.cx, prev.cy - cand.cy) < 0.025
        }
        if !dup {
            kept.append(cand)
        }
    }

    return kept.map { c in
        [
            "x": round4(c.x),
            "y": round4(c.y),
            "w": round4(c.w),
            "h": round4(c.h),
            "cx": round4(c.cx),
            "cy": round4(c.cy),
            "score": round4(c.score),
            "style": c.style,
        ]
    }
}

// MARK: - Inventory Grid, Cell OCR & Icon Template Matching

func renderRGBABuffer(image: CGImage, width: Int, height: Int, quality: CGInterpolationQuality = .high) -> [UInt8]? {
    guard width > 0 && height > 0 else { return nil }
    let bytesPerRow = width * 4
    var buffer = [UInt8](repeating: 0, count: height * bytesPerRow)
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: &buffer,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
          ) else {
        return nil
    }
    ctx.interpolationQuality = quality
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return buffer
}

func cgImageFromRGBA(_ buffer: [UInt8], width: Int, height: Int) -> CGImage? {
    let bytesPerRow = width * 4
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
    let data = Data(buffer)
    guard let provider = CGDataProvider(data: data as CFData) else { return nil }
    return CGImage(
        width: width,
        height: height,
        bitsPerComponent: 8,
        bitsPerPixel: 32,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
        provider: provider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
    )
}

func encodePNGDataURL(image: CGImage, size: Int) -> String? {
    let target = max(16, min(256, size))
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: nil,
            width: target,
            height: target,
            bitsPerComponent: 8,
            bytesPerRow: target * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
          ) else {
        return nil
    }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: target, height: target))
    guard let resized = ctx.makeImage() else { return nil }
    let outData = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(outData, "public.png" as CFString, 1, nil) else {
        return nil
    }
    CGImageDestinationAddImage(dest, resized, nil)
    guard CGImageDestinationFinalize(dest) else { return nil }
    let b64 = (outData as Data).base64EncodedString()
    return "data:image/png;base64,\(b64)"
}

func createPaddedUpscaledImage(
    crop: CGImage,
    scale: Double,
    padPx: Int,
    bgR: CGFloat = 0.25,
    bgG: CGFloat = 0.20,
    bgB: CGFloat = 0.16
) -> CGImage? {
    let effScale = max(1.0, min(6.0, scale))
    let dstW = max(1, Int((Double(crop.width) * effScale).rounded()))
    let dstH = max(1, Int((Double(crop.height) * effScale).rounded()))
    let pad = max(0, padPx)
    let outW = dstW + pad * 2
    let outH = dstH + pad * 2
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: nil,
            width: outW,
            height: outH,
            bitsPerComponent: 8,
            bytesPerRow: outW * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
          ) else {
        return nil
    }
    ctx.setFillColor(red: bgR, green: bgG, blue: bgB, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: outW, height: outH))
    ctx.interpolationQuality = .high
    ctx.draw(crop, in: CGRect(x: pad, y: pad, width: dstW, height: dstH))
    return ctx.makeImage()
}

func createOutlinedWhiteTextMask(
    crop: CGImage,
    scale: Double,
    padPx: Int,
    requireDarkOutline: Bool,
    lumaFloor: Double = 175.0,
    darkCeiling: Double = 115.0
) -> CGImage? {
    let w = crop.width
    let h = crop.height
    guard w >= 4 && h >= 4, let rgba = renderRGBABuffer(image: crop, width: w, height: h) else {
        return nil
    }
    let total = w * h
    var luma = [Double](repeating: 0.0, count: total)
    var isWhite = [UInt8](repeating: 0, count: total)
    var isDark = [UInt8](repeating: 0, count: total)

    for i in 0..<total {
        let off = i * 4
        let r = Double(rgba[off])
        let g = Double(rgba[off + 1])
        let b = Double(rgba[off + 2])
        let l = 0.299 * r + 0.587 * g + 0.114 * b
        let sat = max(r, max(g, b)) - min(r, min(g, b))
        luma[i] = l
        if l >= lumaFloor && sat <= 85.0 {
            isWhite[i] = 1
        }
        if l <= darkCeiling {
            isDark[i] = 1
        }
    }

    var maskRGBA = [UInt8](repeating: 255, count: total * 4)
    let rad = 3
    for y in 0..<h {
        for x in 0..<w {
            let idx = y * w + x
            if isWhite[idx] == 0 { continue }
            var keep = !requireDarkOutline
            if requireDarkOutline {
                let y0 = max(0, y - rad), y1 = min(h - 1, y + rad)
                let x0 = max(0, x - rad), x1 = min(w - 1, x + rad)
                outer: for yy in y0...y1 {
                    let rowOff = yy * w
                    for xx in x0...x1 {
                        if isDark[rowOff + xx] != 0 {
                            keep = true
                            break outer
                        }
                    }
                }
            }
            if keep {
                let off = idx * 4
                maskRGBA[off] = 0
                maskRGBA[off + 1] = 0
                maskRGBA[off + 2] = 0
                maskRGBA[off + 3] = 255
            }
        }
    }

    guard let maskImg = cgImageFromRGBA(maskRGBA, width: w, height: h) else {
        return nil
    }
    return createPaddedUpscaledImage(
        crop: maskImg,
        scale: scale,
        padPx: padPx,
        bgR: 1.0,
        bgG: 1.0,
        bgB: 1.0
    )
}

    // Extract warm-brown-outlined white stack-count digits cleanly using connected-component filtering
    // and place an upright "QTY" anchor tightly adjacent on a uniform white background so Vision reads
    // every 1-to-3-digit stack count ("QTY 9", "QTY 6", "QTY 10", "QTY 4", "QTY 155") on ONE upright line.
    func createAnchoredQtyImage(
        crop: CGImage,
        scale: Double,
        useBinaryMask: Bool
    ) -> CGImage? {
        let w = crop.width
        let h = crop.height
        guard w >= 6 && h >= 6, let rgba = renderRGBABuffer(image: crop, width: w, height: h, quality: .none) else {
            return nil
        }

        let total = w * h
        var isWhite = [UInt8](repeating: 0, count: total)
        var isOutline = [UInt8](repeating: 0, count: total)

        for i in 0..<total {
            let off = i * 4
            let r = Int(rgba[off])
            let g = Int(rgba[off + 1])
            let b = Int(rgba[off + 2])
            let l = 0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)
            let sat = max(r, max(g, b)) - min(r, min(g, b))
            if l >= 176.0 && sat <= 70 {
                isWhite[i] = 1
            }
            // MHXY stack-count stroke is warm dark-brown (R>B, luma<=155) OR classic dark outline (luma<=92)
            let isBrownStroke = (l <= 155.0 && r >= 75 && (r - b) >= 24 && g <= r + 12)
            let isDarkStroke = (l <= 92.0)
            if isBrownStroke || isDarkStroke {
                isOutline[i] = 1
            }
        }

        let xMaxLim = max(1, w - 1)
        let yMaxLim = max(1, h - 1)
        var rawMask = [UInt8](repeating: 0, count: total)
        let rad = 2

        for y in 0..<yMaxLim {
            for x in 0..<xMaxLim {
                let idx = y * w + x
                if isWhite[idx] == 0 { continue }
                var hasStroke = false
                let yy0 = max(0, y - rad), yy1 = min(h - 1, y + rad)
                let xx0 = max(0, x - rad), xx1 = min(w - 1, x + rad)
                outer: for yy in yy0...yy1 {
                    let rowOff = yy * w
                    for xx in xx0...xx1 {
                        if isOutline[rowOff + xx] != 0 {
                            hasStroke = true
                            break outer
                        }
                    }
                }
                if hasStroke {
                    rawMask[idx] = 1
                }
            }
        }

        // Connected-component filter: keep digit-sized components sitting near the bottom-right baseline!
        var visited = [UInt8](repeating: 0, count: total)
        var queue: [Int] = []
        queue.reserveCapacity(256)

        struct Comp {
            let pixels: [Int]
            let x0: Int, y0: Int, x1: Int, y1: Int
        }
        var comps: [Comp] = []

        for y in 0..<h {
            for x in 0..<w {
                let sIdx = y * w + x
                if rawMask[sIdx] == 0 || visited[sIdx] != 0 { continue }
                visited[sIdx] = 1
                queue.removeAll(keepingCapacity: true)
                queue.append(sIdx)
                var head = 0
                var cx0 = x, cx1 = x, cy0 = y, cy1 = y
                while head < queue.count {
                    let cur = queue[head]; head += 1
                    let px = cur % w, py = cur / w
                    if px < cx0 { cx0 = px }
                    if px > cx1 { cx1 = px }
                    if py < cy0 { cy0 = py }
                    if py > cy1 { cy1 = py }
                    for ny in max(0, py - 1)...min(h - 1, py + 1) {
                        for nx in max(0, px - 1)...min(w - 1, px + 1) {
                            let ni = ny * w + nx
                            if rawMask[ni] != 0 && visited[ni] == 0 {
                                visited[ni] = 1
                                queue.append(ni)
                            }
                        }
                    }
                }
                let cw = cx1 - cx0 + 1
                let ch = cy1 - cy0 + 1
                // Digit height is ~32%-92% of bottom-right crop height, sits near bottom (>=52% down)
                let minDigitH = max(7, Int(Double(h) * 0.32))
                let maxDigitW = Int(Double(w) * 0.94)
                if ch >= minDigitH && cw <= maxDigitW && Double(cy1) >= Double(h) * 0.52 && queue.count >= 8 {
                    comps.append(Comp(pixels: queue, x0: cx0, y0: cy0, x1: cx1, y1: cy1))
                }
            }
        }

        // Keep only components horizontally connected/near the rightmost digit cluster (prevents left icon bleed)
        comps.sort { $0.x1 > $1.x1 }
        guard let rightmost = comps.first else { return nil }
        // Must actually be in the right half of the badge crop
        guard Double(rightmost.x1) >= Double(w) * 0.55 else { return nil }

        var kept: [Comp] = [rightmost]
        var clusterMinX = rightmost.x0
        var clusterY0 = rightmost.y0
        var clusterY1 = rightmost.y1
        let maxGapX = max(8, Int(Double(h) * 0.32))
        for c in comps.dropFirst() {
            // Check horizontal proximity to current rightmost cluster & vertical baseline alignment
            if (clusterMinX - c.x1) <= maxGapX && abs(c.y1 - clusterY1) <= max(5, Int(Double(h) * 0.22)) {
                kept.append(c)
                if c.x0 < clusterMinX { clusterMinX = c.x0 }
                if c.y0 < clusterY0 { clusterY0 = c.y0 }
                if c.y1 > clusterY1 { clusterY1 = c.y1 }
            }
        }

        var digitMask = [UInt8](repeating: 0, count: total)
        var minX = w, maxX = -1, minY = h, maxY = -1
        for c in kept {
            for p in c.pixels { digitMask[p] = 1 }
            if c.x0 < minX { minX = c.x0 }
            if c.x1 > maxX { maxX = c.x1 }
            if c.y0 < minY { minY = c.y0 }
            if c.y1 > maxY { maxY = c.y1 }
        }

        let bx0 = max(0, minX - 2)
        let by0 = max(0, minY - 2)
        let bx1 = min(w, maxX + 3)
        let by1 = min(h, maxY + 3)
        let bw = bx1 - bx0
        let bh = by1 - by0
        guard bw >= 4 && bh >= 7 else { return nil }

        let effScale = max(2.5, min(6.0, scale))
        let dstW = max(1, Int((Double(bw) * effScale).rounded()))
        let dstH = max(1, Int((Double(bh) * effScale).rounded()))

        if !useBinaryMask {
            // Clean padded RGB crop of the isolated digit cluster (no artificial seam)
            guard let sub = crop.cropping(to: CGRect(x: max(0, bx0 - 2), y: max(0, by0 - 2), width: min(w - max(0, bx0 - 2), bw + 4), height: min(h - max(0, by0 - 2), bh + 4))) else {
                return nil
            }
            return createPaddedUpscaledImage(crop: sub, scale: effScale, padPx: 20, bgR: 0.45, bgG: 0.35, bgB: 0.25)
        }

        var maskRGBA = [UInt8](repeating: 255, count: bw * bh * 4)
        for yy in 0..<bh {
            for xx in 0..<bw {
                let srcIdx = (by0 + yy) * w + (bx0 + xx)
                if digitMask[srcIdx] != 0 {
                    let dstOff = (yy * bw + xx) * 4
                    maskRGBA[dstOff] = 0
                    maskRGBA[dstOff + 1] = 0
                    maskRGBA[dstOff + 2] = 0
                    maskRGBA[dstOff + 3] = 255
                }
            }
        }
        guard let patchImg = cgImageFromRGBA(maskRGBA, width: bw, height: bh) else { return nil }

        let padY = 24
        let padLeft = 20
        let padRight = 24
        let gapPx = max(8, Int(Double(dstH) * 0.22))

        // Match synthetic "No." cap height closely to actual digit height on uniform pure-white canvas
        let digitInkH = Double(maxY - minY + 1) * effScale
        let fontSize = max(22.0, digitInkH * 1.24)
        let font = NSFont.boldSystemFont(ofSize: CGFloat(fontSize))
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor.black,
        ]
        let label = NSAttributedString(string: "QTY", attributes: attrs)
        let sz = label.size()

        let anchorW = padLeft + Int(sz.width.rounded(.up)) + gapPx
        let outW = anchorW + dstW + padRight
        let outH = max(dstH, Int(sz.height.rounded(.up))) + padY * 2

        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: outW,
            pixelsHigh: outH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: outW * 4,
            bitsPerPixel: 32
        )
        guard let bitmap = rep, let nsCtx = NSGraphicsContext(bitmapImageRep: bitmap) else {
            return nil
        }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = nsCtx
        let cg = nsCtx.cgContext
        cg.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        cg.fill(CGRect(x: 0, y: 0, width: outW, height: outH))

        let patchY = (outH - dstH) / 2
        cg.interpolationQuality = .high
        cg.draw(patchImg, in: CGRect(x: anchorW, y: patchY, width: dstW, height: dstH))

        let textY = (CGFloat(outH) - sz.height) * 0.5
        label.draw(at: NSPoint(x: CGFloat(padLeft), y: textY))

        NSGraphicsContext.restoreGraphicsState()
        return bitmap.cgImage
    }

    func runSingleCropOCR(
    image: CGImage,
    languages: [String],
    minHeight: Float = 0.08,
    topK: Int = 3
) -> [[String: Any]] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.recognitionLanguages = languages
    req.usesLanguageCorrection = false
    req.minimumTextHeight = minHeight

    let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
    do {
        try handler.perform([req])
    } catch {
        return []
    }

    struct RawObs {
        let text: String
        let confidence: Double
        let candidates: [String]
        let minX: Double
        let topY: Double
    }

    var items: [RawObs] = []
    for obs in req.results ?? [] {
        let cands = obs.topCandidates(max(1, topK))
        guard let first = cands.first else { continue }
        let b = obs.boundingBox
        items.append(RawObs(
            text: first.string,
            confidence: Double(first.confidence),
            candidates: cands.map { $0.string },
            minX: Double(b.minX),
            topY: 1.0 - Double(b.maxY)
        ))
    }

    items.sort { a, b in
        if abs(a.topY - b.topY) > 0.25 { return a.topY < b.topY }
        return a.minX < b.minX
    }

    return items.map { it in
        [
            "text": it.text,
            "confidence": round4(it.confidence),
            "candidates": it.candidates,
            "x": round4(it.minX),
            "y": round4(it.topY),
        ]
    }
}

func detectBeigeGridInRegion(
    rgba: [UInt8],
    imgW: Int,
    imgH: Int,
    rx: Int,
    ry: Int,
    rw: Int,
    rh: Int
) -> [String: Any] {
    let x0 = max(0, min(imgW - 1, rx))
    let y0 = max(0, min(imgH - 1, ry))
    let x1 = max(x0 + 1, min(imgW, rx + rw))
    let y1 = max(y0 + 1, min(imgH, ry + rh))
    let w = x1 - x0
    let h = y1 - y0
    guard w >= 40 && h >= 40 else {
        return ["found": false, "rows": 0, "cols": 0, "cells": []]
    }

    var colGap = [Double](repeating: 0.0, count: w)
    var rowGap = [Double](repeating: 0.0, count: h)
    let stride = imgW * 4

    rgba.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return }
        for yy in 0..<h {
            let rowOff = (y0 + yy) * stride
            var rHits = 0
            for xx in 0..<w {
                let off = rowOff + (x0 + xx) * 4
                let r = Int(base[off])
                let g = Int(base[off + 1])
                let b = Int(base[off + 2])
                // Light warm cream/beige warehouse panel background between cells (exclude crisp white cell borders)
                let isCrispWhiteBorder = (r >= 242 && g >= 236 && b >= 220)
                if !isCrispWhiteBorder && r >= 205 && g >= 182 && b >= 145 && r >= g - 5 && g >= b - 5 && (r - b) <= 78 {
                    rHits += 1
                    colGap[xx] += 1.0
                }
            }
            rowGap[yy] = Double(rHits) / Double(w)
        }
    }
    for xx in 0..<w {
        colGap[xx] /= Double(h)
    }

    func smooth(_ arr: [Double]) -> [Double] {
        let n = arr.count
        var out = [Double](repeating: 0.0, count: n)
        for i in 0..<n {
            let a = max(0, i - 1)
            let b = min(n - 1, i + 1)
            var s = 0.0
            for j in a...b { s += arr[j] }
            out[i] = s / Double(b - a + 1)
        }
        return out
    }

    func extractRuns(_ profile: [Double], threshold: Double, minLen: Int) -> [(Int, Int)] {
        let sm = smooth(profile)
        var runs: [(Int, Int)] = []
        var inRun = false
        var start = 0
        for i in 0..<sm.count {
            let isCell = sm[i] < threshold
            if isCell && !inRun {
                inRun = true
                start = i
            } else if !isCell && inRun {
                inRun = false
                if i - start >= minLen {
                    runs.append((start, i))
                }
            }
        }
        if inRun && sm.count - start >= minLen {
            runs.append((start, sm.count))
        }
        return runs
    }

    func filterConsistentRuns(_ runs: [(Int, Int)]) -> [(Int, Int)] {
        guard runs.count >= 2 else { return runs }
        let lengths = runs.map { $0.1 - $0.0 }.sorted()
        let med = Double(lengths[lengths.count / 2])
        guard med >= 20.0 else { return [] }
        return runs.filter { r in
            let len = Double(r.1 - r.0)
            return len >= med * 0.65 && len <= med * 1.40
        }
    }

    let minCellPx = max(24, Int(Double(min(w, h)) * 0.08))
    var bestCols: [(Int, Int)] = []
    var bestRows: [(Int, Int)] = []
    var bestScore = -1.0

    for thresh in [0.58, 0.50, 0.66, 0.42] {
        let cols = filterConsistentRuns(extractRuns(colGap, threshold: thresh, minLen: minCellPx))
        let rows = filterConsistentRuns(extractRuns(rowGap, threshold: thresh, minLen: minCellPx))
        guard !cols.isEmpty && !rows.isEmpty && cols.count <= 6 && rows.count <= 6 else { continue }
        let medW = Double(cols.map { $0.1 - $0.0 }.sorted()[cols.count / 2])
        let medH = Double(rows.map { $0.1 - $0.0 }.sorted()[rows.count / 2])
        let aspect = medW / max(1.0, medH)
        if aspect < 0.72 || aspect > 1.38 { continue }
        let aspectPenalty = abs(1.0 - aspect) * 5.0
        let countBonus = Double(cols.count * rows.count) + (cols.count == 5 && rows.count == 5 ? 10.0 : 0.0)
        let score = countBonus - aspectPenalty
        if score > bestScore {
            bestScore = score
            bestCols = cols
            bestRows = rows
        }
    }

    guard !bestCols.isEmpty && !bestRows.isEmpty else {
        return ["found": false, "rows": 0, "cols": 0, "cells": []]
    }

    var cellsOut: [[String: Any]] = []
    let fW = Double(imgW)
    let fH = Double(imgH)
    for (rIdx, rSpan) in bestRows.enumerated() {
        for (cIdx, cSpan) in bestCols.enumerated() {
            let rawW = Double(cSpan.1 - cSpan.0)
            let rawH = Double(rSpan.1 - rSpan.0)
            let padX = rawW * 0.045
            let padY = rawH * 0.045
            let px0 = max(0.0, Double(x0 + cSpan.0) - padX)
            let py0 = max(0.0, Double(y0 + rSpan.0) - padY)
            let px1 = min(fW, Double(x0 + cSpan.1) + padX)
            let py1 = min(fH, Double(y0 + rSpan.1) + padY)
            cellsOut.append([
                "row": rIdx,
                "col": cIdx,
                "x": round4(px0 / fW),
                "y": round4(py0 / fH),
                "w": round4((px1 - px0) / fW),
                "h": round4((py1 - py0) / fH),
            ])
        }
    }

    return [
        "found": true,
        "rows": bestRows.count,
        "cols": bestCols.count,
        "cells": cellsOut,
    ]
}

// MARK: - Icon Descriptor Math (Neidan Orb & Fabao Icon)

struct NeidanGrid {
    let dim: Int  // 36 for cell, 32 for template
    let white: [Float]
    let luma: [Float]
    let gx: [Float]
    let gy: [Float]
}

struct FabaoGrid {
    let dim: Int  // 36 for cell, 32 for template
    let r: [Float]
    let g: [Float]
    let b: [Float]
    let gx: [Float]
    let gy: [Float]
    let hist: [Float]  // 64-bin L2-normalized RGB histogram
}

struct NeidanTemplateEntry {
    let itemName: String
    let category: String
    let source: String
    let scales: [NeidanGrid]
}

struct FabaoTemplateEntry {
    let itemName: String
    let category: String
    let source: String
    let scales: [FabaoGrid]
}

// Precomputed circular glyph mask indices for 32x32 comparison window (r <= 0.72 * 16 = 11.5)
let NEIDAN_MASK_INDICES: [Int] = {
    var out: [Int] = []
    let center: Float = 15.5
    let maxR2: Float = 11.5 * 11.5
    for y in 0..<32 {
        let dy = Float(y) - center
        for x in 0..<32 {
            let dx = Float(x) - center
            if dx * dx + dy * dy <= maxR2 {
                out.append(y * 32 + x)
            }
        }
    }
    return out
}()

// Precomputed interior mask indices for 32x32 Fabao comparison:
// masks out outer 2px border, top-right purple '精华' swirl (x>=21, y<=10), and bottom-right stack badge (x>=17, y>=19)
let FABAO_MASK_INDICES: [Int] = {
    var out: [Int] = []
    for y in 2..<30 {
        for x in 2..<30 {
            if x >= 17 && y >= 19 { continue }
            if x >= 21 && y <= 10 { continue }
            out.append(y * 32 + x)
        }
    }
    return out
}()

func computeSobel(_ src: [Float], dim: Int) -> ([Float], [Float]) {
    var gx = [Float](repeating: 0.0, count: dim * dim)
    var gy = [Float](repeating: 0.0, count: dim * dim)
    guard dim >= 3 else { return (gx, gy) }
    for y in 1..<(dim - 1) {
        let r0 = (y - 1) * dim
        let r1 = y * dim
        let r2 = (y + 1) * dim
        for x in 1..<(dim - 1) {
            let tl = src[r0 + x - 1], tc = src[r0 + x], tr = src[r0 + x + 1]
            let ml = src[r1 + x - 1],                  mr = src[r1 + x + 1]
            let bl = src[r2 + x - 1], bc = src[r2 + x], br = src[r2 + x + 1]
            gx[r1 + x] = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl)
            gy[r1 + x] = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr)
        }
    }
    return (gx, gy)
}

func locateTightBlueOrbRect(image: CGImage) -> CGRect {
    let probe = 64
    let fullRect = CGRect(
        x: Double(image.width) * 0.08,
        y: Double(image.height) * 0.08,
        width: Double(image.width) * 0.84,
        height: Double(image.height) * 0.84
    )
    guard let rgba = renderRGBABuffer(image: image, width: probe, height: probe, quality: .medium) else {
        return fullRect
    }

    var xs: [Int] = []
    var ys: [Int] = []
    xs.reserveCapacity(2048)
    ys.reserveCapacity(2048)

    for y in 0..<probe {
        let rowOff = y * probe * 4
        for x in 0..<probe {
            let off = rowOff + x * 4
            let a = Int(rgba[off + 3])
            if a < 128 { continue }
            let r = Int(rgba[off])
            let g = Int(rgba[off + 1])
            let b = Int(rgba[off + 2])
            if b >= 135 && (b - r) >= 35 && b >= g - 15 {
                xs.append(x)
                ys.append(y)
            }
        }
    }

    guard xs.count >= 120 else { return fullRect }
    xs.sort()
    ys.sort()
    let trim = max(0, Int(Double(xs.count) * 0.015))
    let ox0 = xs[trim]
    let ox1 = xs[xs.count - 1 - trim]
    let oy0 = ys[trim]
    let oy1 = ys[ys.count - 1 - trim]
    let ow = ox1 - ox0 + 1
    let oh = oy1 - oy0 + 1
    guard ow >= 18 && oh >= 18 else { return fullRect }

    let side = Double(max(ow, oh)) / Double(probe)
    let cx = (Double(ox0 + ox1) * 0.5 + 0.5) / Double(probe)
    let cy = (Double(oy0 + oy1) * 0.5 + 0.5) / Double(probe)

    let fw = Double(image.width)
    let fh = Double(image.height)
    let rx = max(0.0, (cx - side * 0.5) * fw)
    let ry = max(0.0, (cy - side * 0.5) * fh)
    let rw = min(fw - rx, side * fw)
    let rh = min(fh - ry, side * fh)
    if rw < 8.0 || rh < 8.0 { return fullRect }
    return CGRect(x: rx, y: ry, width: rw, height: rh)
}

func locateTightFabaoRect(image: CGImage, isTemplate: Bool) -> CGRect {
    let fw = Double(image.width)
    let fh = Double(image.height)
    let defaultCrop = CGRect(x: fw * 0.07, y: fh * 0.07, width: fw * 0.86, height: fh * 0.86)
    if !isTemplate {
        return defaultCrop
    }
    let probe = 64
    guard let rgba = renderRGBABuffer(image: image, width: probe, height: probe, quality: .medium) else {
        return defaultCrop
    }
    var transparentCount = 0
    var minX = probe, maxX = -1, minY = probe, maxY = -1
    for y in 0..<probe {
        let rowOff = y * probe * 4
        for x in 0..<probe {
            let a = Int(rgba[rowOff + x * 4 + 3])
            if a < 64 {
                transparentCount += 1
            } else {
                if x < minX { minX = x }
                if x > maxX { maxX = x }
                if y < minY { minY = y }
                if y > maxY { maxY = y }
            }
        }
    }
    // Only use alpha tight-crop when template actually has meaningful transparency
    guard transparentCount > (probe * probe / 20), maxX > minX + 10, maxY > minY + 10 else {
        return defaultCrop
    }
    let ow = Double(maxX - minX + 1) / Double(probe)
    let oh = Double(maxY - minY + 1) / Double(probe)
    let side = min(1.0, max(ow, oh) * 1.06)
    let cx = (Double(minX + maxX) * 0.5 + 0.5) / Double(probe)
    let cy = (Double(minY + maxY) * 0.5 + 0.5) / Double(probe)
    let rx = max(0.0, (cx - side * 0.5) * fw)
    let ry = max(0.0, (cy - side * 0.5) * fh)
    let rw = min(fw - rx, side * fw)
    let rh = min(fh - ry, side * fh)
    return CGRect(x: rx, y: ry, width: rw, height: rh)
}

func scaledRect(_ base: CGRect, scale: Double, imgW: Double, imgH: Double) -> CGRect {
    let cx = base.midX
    let cy = base.midY
    // scale > 1 zooms in on center (smaller crop box); scale < 1 zooms out
    let nw = base.width / scale
    let nh = base.height / scale
    let rx = max(0.0, min(imgW - 2.0, cx - nw * 0.5))
    let ry = max(0.0, min(imgH - 2.0, cy - nh * 0.5))
    let rw = max(2.0, min(imgW - rx, nw))
    let rh = max(2.0, min(imgH - ry, nh))
    return CGRect(x: rx, y: ry, width: rw, height: rh)
}

func buildNeidanGrid(from image: CGImage, cropRect: CGRect, dim: Int) -> NeidanGrid? {
    let targetImg: CGImage
    if let cropped = image.cropping(to: cropRect.integral) {
        targetImg = cropped
    } else {
        targetImg = image
    }
    guard let rgba = renderRGBABuffer(image: targetImg, width: dim, height: dim, quality: .high) else {
        return nil
    }
    let n = dim * dim
    var white = [Float](repeating: 0.0, count: n)
    var luma = [Float](repeating: 0.0, count: n)
    for i in 0..<n {
        let off = i * 4
        let r = Float(rgba[off])
        let g = Float(rgba[off + 1])
        let b = Float(rgba[off + 2])
        // Suppress blue orb background cleanly, isolating the bright white inner glyph
        let blueExcess = max(0.0, b - r)
        white[i] = max(0.0, r - 0.35 * blueExcess)
        luma[i] = 0.299 * r + 0.587 * g + 0.114 * b
    }
    let (gx, gy) = computeSobel(white, dim: dim)
    return NeidanGrid(dim: dim, white: white, luma: luma, gx: gx, gy: gy)
}

func buildFabaoGrid(from image: CGImage, cropRect: CGRect, dim: Int) -> FabaoGrid? {
    let targetImg: CGImage
    if let cropped = image.cropping(to: cropRect.integral) {
        targetImg = cropped
    } else {
        targetImg = image
    }
    guard let rgba = renderRGBABuffer(image: targetImg, width: dim, height: dim, quality: .high) else {
        return nil
    }
    let n = dim * dim
    var chR = [Float](repeating: 0.0, count: n)
    var chG = [Float](repeating: 0.0, count: n)
    var chB = [Float](repeating: 0.0, count: n)
    var luma = [Float](repeating: 0.0, count: n)
    var hist = [Float](repeating: 0.0, count: 64)

    for y in 0..<dim {
        for x in 0..<dim {
            let i = y * dim + x
            let off = i * 4
            let a = Int(rgba[off + 3])
            let r = Float(rgba[off])
            let g = Float(rgba[off + 1])
            let b = Float(rgba[off + 2])
            chR[i] = r
            chG[i] = g
            chB[i] = b
            luma[i] = 0.299 * r + 0.587 * g + 0.114 * b

            // Exclude outer border, bottom-right badge, top-right '精华' swirl, transparent pixels, and flat warehouse beige background
            let fx = Float(x) / Float(dim)
            let fy = Float(y) / Float(dim)
            if a >= 128 && fx >= 0.06 && fx <= 0.94 && fy >= 0.06 && fy <= 0.94 && !(fx >= 0.53 && fy >= 0.59) && !(fx >= 0.65 && fy <= 0.34) {
                let isBeigeBg = (r >= 145 && r <= 205 && g >= 115 && g <= 178 && b >= 85 && b <= 145 && (r - b) >= 30 && (r - b) <= 75)
                if !isBeigeBg {
                    let br = min(3, Int(r) >> 6)
                    let bg = min(3, Int(g) >> 6)
                    let bb = min(3, Int(b) >> 6)
                    hist[(br << 4) | (bg << 2) | bb] += 1.0
                }
            }
        }
    }
    var hNorm: Float = 0.0
    for v in hist { hNorm += v * v }
    hNorm = sqrt(hNorm)
    if hNorm > 1e-6 {
        for i in 0..<64 { hist[i] /= hNorm }
    }
    let (gx, gy) = computeSobel(luma, dim: dim)
    return FabaoGrid(dim: dim, r: chR, g: chG, b: chB, gx: gx, gy: gy, hist: hist)
}

func scoreNeidanPair(cell: NeidanGrid, tmpl: NeidanGrid) -> Double {
    // cell is 36x36, tmpl is 32x32; search shifts dx, dy in 0..4 (centered at 2)
    var bestScore: Float = 0.0
    let mask = NEIDAN_MASK_INDICES
    let countF = Float(mask.count)

    // Precompute template stats
    var tWMean: Float = 0.0, tLMean: Float = 0.0
    for idx in mask {
        tWMean += tmpl.white[idx]
        tLMean += tmpl.luma[idx]
    }
    tWMean /= countF
    tLMean /= countF

    var tWVar: Float = 0.0, tLVar: Float = 0.0, tGNorm: Float = 0.0
    for idx in mask {
        let dw = tmpl.white[idx] - tWMean
        let dl = tmpl.luma[idx] - tLMean
        tWVar += dw * dw
        tLVar += dl * dl
        let gx = tmpl.gx[idx]
        let gy = tmpl.gy[idx]
        tGNorm += gx * gx + gy * gy
    }
    let tWStd = sqrt(max(1e-6, tWVar))
    let tLStd = sqrt(max(1e-6, tLVar))
    let tGStd = sqrt(max(1e-6, tGNorm))

    for dy in 0...4 {
        for dx in 0...4 {
            var cWMean: Float = 0.0, cLMean: Float = 0.0
            for idx in mask {
                let y = idx >> 5
                let x = idx & 31
                let cIdx = (y + dy) * 36 + (x + dx)
                cWMean += cell.white[cIdx]
                cLMean += cell.luma[cIdx]
            }
            cWMean /= countF
            cLMean /= countF

            var cWVar: Float = 0.0, covW: Float = 0.0
            var cLVar: Float = 0.0, covL: Float = 0.0
            var cGNorm: Float = 0.0, dotG: Float = 0.0

            for idx in mask {
                let y = idx >> 5
                let x = idx & 31
                let cIdx = (y + dy) * 36 + (x + dx)

                let cw = cell.white[cIdx] - cWMean
                let tw = tmpl.white[idx] - tWMean
                cWVar += cw * cw
                covW += cw * tw

                let cl = cell.luma[cIdx] - cLMean
                let tl = tmpl.luma[idx] - tLMean
                cLVar += cl * cl
                covL += cl * tl

                let cgx = cell.gx[cIdx], cgy = cell.gy[cIdx]
                let tgx = tmpl.gx[idx], tgy = tmpl.gy[idx]
                cGNorm += cgx * cgx + cgy * cgy
                dotG += cgx * tgx + cgy * tgy
            }

            let nccW = covW / (sqrt(max(1e-6, cWVar)) * tWStd)
            let nccL = covL / (sqrt(max(1e-6, cLVar)) * tLStd)
            let cosG = dotG / (sqrt(max(1e-6, cGNorm)) * tGStd)
            let combined = 0.45 * max(0.0, nccW) + 0.40 * max(0.0, cosG) + 0.15 * max(0.0, nccL)
            if combined > bestScore {
                bestScore = combined
            }
        }
    }
    return Double(min(1.0, max(0.0, bestScore)))
}

func scoreFabaoPair(cell: FabaoGrid, tmpl: FabaoGrid) -> Double {
    var histDot: Float = 0.0
    for i in 0..<64 {
        histDot += cell.hist[i] * tmpl.hist[i]
    }
    let histScore = max(0.0, min(1.0, histDot))

    let mask = FABAO_MASK_INDICES
    let countF = Float(mask.count)

    var tRM: Float = 0.0, tGM: Float = 0.0, tBM: Float = 0.0
    for idx in mask {
        tRM += tmpl.r[idx]; tGM += tmpl.g[idx]; tBM += tmpl.b[idx]
    }
    tRM /= countF; tGM /= countF; tBM /= countF

    var tRV: Float = 0.0, tGV: Float = 0.0, tBV: Float = 0.0, tGN: Float = 0.0
    for idx in mask {
        let dr = tmpl.r[idx] - tRM; tRV += dr * dr
        let dg = tmpl.g[idx] - tGM; tGV += dg * dg
        let db = tmpl.b[idx] - tBM; tBV += db * db
        tGN += tmpl.gx[idx] * tmpl.gx[idx] + tmpl.gy[idx] * tmpl.gy[idx]
    }
    let tRS = sqrt(max(1e-6, tRV))
    let tGS = sqrt(max(1e-6, tGV))
    let tBS = sqrt(max(1e-6, tBV))
    let tEdgeS = sqrt(max(1e-6, tGN))

    var bestScore: Float = 0.0
    for dy in 0...4 {
        for dx in 0...4 {
            var cRM: Float = 0.0, cGM: Float = 0.0, cBM: Float = 0.0
            for idx in mask {
                let y = idx >> 5
                let x = idx & 31
                let cIdx = (y + dy) * 36 + (x + dx)
                cRM += cell.r[cIdx]; cGM += cell.g[cIdx]; cBM += cell.b[cIdx]
            }
            cRM /= countF; cGM /= countF; cBM /= countF

            var cRV: Float = 0.0, covR: Float = 0.0
            var cGV: Float = 0.0, covG: Float = 0.0
            var cBV: Float = 0.0, covB: Float = 0.0
            var cGN: Float = 0.0, dotG: Float = 0.0

            for idx in mask {
                let y = idx >> 5
                let x = idx & 31
                let cIdx = (y + dy) * 36 + (x + dx)

                let cr = cell.r[cIdx] - cRM, tr = tmpl.r[idx] - tRM
                cRV += cr * cr; covR += cr * tr

                let cg = cell.g[cIdx] - cGM, tg = tmpl.g[idx] - tGM
                cGV += cg * cg; covG += cg * tg

                let cb = cell.b[cIdx] - cBM, tb = tmpl.b[idx] - tBM
                cBV += cb * cb; covB += cb * tb

                let cgx = cell.gx[cIdx], cgy = cell.gy[cIdx]
                cGN += cgx * cgx + cgy * cgy
                dotG += cgx * tmpl.gx[idx] + cgy * tmpl.gy[idx]
            }

            let nccR = covR / (sqrt(max(1e-6, cRV)) * tRS)
            let nccG = covG / (sqrt(max(1e-6, cGV)) * tGS)
            let nccB = covB / (sqrt(max(1e-6, cBV)) * tBS)
            let nccRGB = max(0.0, (nccR + nccG + nccB) / 3.0)
            let cosEdge = max(0.0, dotG / (sqrt(max(1e-6, cGN)) * tEdgeS))
            let combined = 0.40 * nccRGB + 0.35 * cosEdge + 0.25 * histScore
            if combined > bestScore {
                bestScore = combined
            }
        }
    }
    return Double(min(1.0, max(0.0, bestScore)))
}

func analyzeCellPixelStats(
    rgba: [UInt8],
    imgW: Int,
    imgH: Int,
    px: Int,
    py: Int,
    pw: Int,
    ph: Int
) -> [String: Any] {
    let ix0 = max(0, min(imgW - 1, px + Int((Double(pw) * 0.12).rounded())))
    let iy0 = max(0, min(imgH - 1, py + Int((Double(ph) * 0.12).rounded())))
    let ix1 = max(ix0 + 1, min(imgW, px + Int((Double(pw) * 0.88).rounded())))
    let iy1 = max(iy0 + 1, min(imgH, py + Int((Double(ph) * 0.88).rounded())))

    let cx = Double(px) + Double(pw) * 0.5
    let cy = Double(py) + Double(ph) * 0.5
    let minSide = Double(min(pw, ph))
    let orbR2 = (minSide * 0.45) * (minSide * 0.45)
    let centerR2 = (minSide * 0.34) * (minSide * 0.34)

    var sumR = 0.0, sumG = 0.0, sumB = 0.0, sumL = 0.0
    var sumR2 = 0.0, sumG2 = 0.0, sumB2 = 0.0, sumL2 = 0.0
    var count = 0
    var orbPixels = 0
    var blueOrbHits = 0
    var deepBlueHits = 0
    var cyanRingHits = 0
    var centerPixels = 0
    var whiteGlyphHits = 0
    var warmHits = 0
    var scrollPaperHits = 0
    var greenRibbonHits = 0

    let stride = imgW * 4
    rgba.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return }
        for y in iy0..<iy1 {
            let rowOff = y * stride
            let dy = Double(y) - cy
            for x in ix0..<ix1 {
                let off = rowOff + x * 4
                let r = Int(base[off])
                let g = Int(base[off + 1])
                let b = Int(base[off + 2])
                let dr = Double(r), dg = Double(g), db = Double(b)
                let luma = 0.299 * dr + 0.587 * dg + 0.114 * db

                sumR += dr; sumG += dg; sumB += db; sumL += luma
                sumR2 += dr * dr; sumG2 += dg * dg; sumB2 += db * db; sumL2 += luma * luma
                count += 1

                if (r - b) >= 35 { warmHits += 1 }
                if r >= 155 && g >= 115 && b <= 140 && (r - b) >= 45 { scrollPaperHits += 1 }
                if g >= 105 && (g - r) >= 12 && (g - b) >= 15 { greenRibbonHits += 1 }

                let dx = Double(x) - cx
                let d2 = dx * dx + dy * dy
                if d2 <= orbR2 {
                    orbPixels += 1
                    if b >= 150 && (b - r) >= 45 && b >= g - 10 {
                        blueOrbHits += 1
                    }
                    if b >= 175 && (b - r) >= 75 {
                        deepBlueHits += 1
                    }
                    if g >= 155 && b >= 155 && (g - r) >= 30 && abs(g - b) <= 35 {
                        cyanRingHits += 1
                    }
                }
                if d2 <= centerR2 {
                    centerPixels += 1
                    if r >= 165 && g >= 180 && b >= 200 {
                        whiteGlyphHits += 1
                    }
                }
            }
        }
    }

    // Detect outlined white stack-badge pixels in bottom-right corner [0.50..0.97, 0.60..0.97]
    let qx0 = max(0, min(imgW - 1, px + Int((Double(pw) * 0.50).rounded())))
    let qy0 = max(0, min(imgH - 1, py + Int((Double(ph) * 0.60).rounded())))
    let qx1 = max(qx0 + 1, min(imgW, px + Int((Double(pw) * 0.97).rounded())))
    let qy1 = max(qy0 + 1, min(imgH, py + Int((Double(ph) * 0.97).rounded())))
    var qtyOutlined = 0
    var qtyWhite = 0
    let qtyTotal = max(1, (qx1 - qx0) * (qy1 - qy0))

    rgba.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return }
        for y in qy0..<qy1 {
            let rowOff = y * stride
            for x in qx0..<qx1 {
                let off = rowOff + x * 4
                let r = Int(base[off]), g = Int(base[off + 1]), b = Int(base[off + 2])
                let l = 0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)
                let sat = max(r, max(g, b)) - min(r, min(g, b))
                if l >= 195.0 && sat <= 65 {
                    qtyWhite += 1
                    let ny0 = max(qy0, y - 3), ny1 = min(qy1 - 1, y + 3)
                    let nx0 = max(qx0, x - 3), nx1 = min(qx1 - 1, x + 3)
                    var hasDark = false
                    outer: for yy in ny0...ny1 {
                        let rOff = yy * stride
                        for xx in nx0...nx1 {
                            let o2 = rOff + xx * 4
                            let r2 = Int(base[o2]), g2 = Int(base[o2 + 1]), b2 = Int(base[o2 + 2])
                            let l2 = 0.299 * Double(r2) + 0.587 * Double(g2) + 0.114 * Double(b2)
                            let isBrown = (l2 <= 148.0 && r2 >= 75 && (r2 - b2) >= 28 && g2 <= r2 + 10)
                            if l2 <= 90.0 || isBrown {
                                hasDark = true
                                break outer
                            }
                        }
                    }
                    if hasDark { qtyOutlined += 1 }
                }
            }
        }
    }

    let n = Double(max(1, count))
    let meanR = sumR / n, meanG = sumG / n, meanB = sumB / n, meanL = sumL / n
    let varR = max(0.0, sumR2 / n - meanR * meanR)
    let varG = max(0.0, sumG2 / n - meanG * meanG)
    let varB = max(0.0, sumB2 / n - meanB * meanB)
    let varL = max(0.0, sumL2 / n - meanL * meanL)
    let stdRGB = sqrt((varR + varG + varB) / 3.0)
    let stdLuma = sqrt(varL)

    let orbDen = Double(max(1, orbPixels))
    let centerDen = Double(max(1, centerPixels))

    return [
        "mean_r": round2(meanR),
        "mean_g": round2(meanG),
        "mean_b": round2(meanB),
        "std_rgb": round2(stdRGB),
        "std_luma": round2(stdLuma),
        "blue_orb_ratio": round4(Double(blueOrbHits) / orbDen),
        "deep_blue_ratio": round4(Double(deepBlueHits) / orbDen),
        "cyan_ring_ratio": round4(Double(cyanRingHits) / orbDen),
        "white_glyph_ratio": round4(Double(whiteGlyphHits) / centerDen),
        "warm_ratio": round4(Double(warmHits) / n),
        "scroll_paper_ratio": round4(Double(scrollPaperHits) / n),
        "green_ribbon_ratio": round4(Double(greenRibbonHits) / n),
        "qty_white_ratio": round4(Double(qtyWhite) / Double(qtyTotal)),
        "qty_outlined_count": qtyOutlined,
    ]
}

func handleParseInventoryCells(_ req: [String: Any]) -> [String: Any] {
    let imagePath = asString(req["image_path"])
    if imagePath.isEmpty {
        return errResponse("Missing image_path", code: "invalid_params")
    }
    guard let loaded = loadCGImage(path: imagePath) else {
        return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
    }
    let fullImg = loaded.image
    let imgW = loaded.width
    let imgH = loaded.height
    guard let fullRGBA = renderRGBABuffer(image: fullImg, width: imgW, height: imgH, quality: .none) else {
        return errResponse("Failed to render RGBA buffer", code: "image_render_failed")
    }

    let rawCells = (req["cells"] as? [[String: Any]]) ?? []
    let thumbSize = max(32, min(160, asInt(req["thumb_size"], default: 72) ?? 72))
    let includeThumbs = (req["include_thumbnails"] as? Bool) ?? true
    let emptyStdRGB = asDouble(req["empty_std_rgb_threshold"], default: 15.0) ?? 15.0
    let emptyStdLuma = asDouble(req["empty_std_luma_threshold"], default: 12.0) ?? 12.0
    let runLabelOCR = (req["run_label_ocr"] as? Bool) ?? false
    let runQtyOCR = (req["run_qty_ocr"] as? Bool) ?? false
    let alwaysRunQtyOCR = (req["always_run_qty_ocr"] as? Bool) ?? false
    let labelScale = asDouble(req["label_ocr_scale"], default: 3.0) ?? 3.0
    let qtyScale = asDouble(req["qty_ocr_scale"], default: 4.0) ?? 4.0
    let matchMode = asString(req["match_mode"], default: "none")
    let topK = max(1, min(10, asInt(req["top_k"], default: 5) ?? 5))

    let labelSub = req["label_subrect"] as? [String: Any]
    let lSubX = asDouble(labelSub?["x"], default: 0.0) ?? 0.0
    let lSubY = asDouble(labelSub?["y"], default: 0.62) ?? 0.62
    let lSubW = asDouble(labelSub?["w"], default: 1.0) ?? 1.0
    let lSubH = asDouble(labelSub?["h"], default: 0.38) ?? 0.38

    let qtySub = req["qty_subrect"] as? [String: Any]
    let qSubX = asDouble(qtySub?["x"], default: 0.44) ?? 0.44
    let qSubY = asDouble(qtySub?["y"], default: 0.56) ?? 0.56
    let qSubW = asDouble(qtySub?["w"], default: 0.56) ?? 0.56
    let qSubH = asDouble(qtySub?["h"], default: 0.44) ?? 0.44

    // Preload templates once for the whole grid
    let rawTemplates = (req["templates"] as? [[String: Any]]) ?? []
    var neidanTemplates: [NeidanTemplateEntry] = []
    var fabaoTemplates: [FabaoTemplateEntry] = []

    if matchMode == "neidan_orb" && !rawTemplates.isEmpty {
        let scales = [0.92, 1.00, 1.08]
        for t in rawTemplates {
            let path = asString(t["path"])
            let itemName = asString(t["item_name"])
            let cat = asString(t["category"], default: "低级内丹")
            let source = asString(t["source"], default: "official")
            if path.isEmpty || itemName.isEmpty { continue }
            guard let tImg = loadCGImage(path: path)?.image else { continue }
            let baseRect = locateTightBlueOrbRect(image: tImg)
            var grids: [NeidanGrid] = []
            for sc in scales {
                let r = scaledRect(baseRect, scale: sc, imgW: Double(tImg.width), imgH: Double(tImg.height))
                if let g = buildNeidanGrid(from: tImg, cropRect: r, dim: 32) {
                    grids.append(g)
                }
            }
            if !grids.isEmpty {
                neidanTemplates.append(NeidanTemplateEntry(itemName: itemName, category: cat, source: source, scales: grids))
            }
        }
    } else if matchMode == "fabao_icon" && !rawTemplates.isEmpty {
        let scales = [0.93, 1.00, 1.07]
        for t in rawTemplates {
            let path = asString(t["path"])
            let itemName = asString(t["item_name"])
            let cat = asString(t["category"], default: "法宝")
            let source = asString(t["source"], default: "official")
            if path.isEmpty || itemName.isEmpty { continue }
            guard let tImg = loadCGImage(path: path)?.image else { continue }
            let baseRect = locateTightFabaoRect(image: tImg, isTemplate: source != "custom")
            var grids: [FabaoGrid] = []
            for sc in scales {
                let r = scaledRect(baseRect, scale: sc, imgW: Double(tImg.width), imgH: Double(tImg.height))
                if let g = buildFabaoGrid(from: tImg, cropRect: r, dim: 32) {
                    grids.append(g)
                }
            }
            if !grids.isEmpty {
                fabaoTemplates.append(FabaoTemplateEntry(itemName: itemName, category: cat, source: source, scales: grids))
            }
        }
    }

    var outCells: [[String: Any]] = []
    outCells.reserveCapacity(rawCells.count)

    for (idx, cellObj) in rawCells.enumerated() {
        let cellId = asString(cellObj["id"], default: "c\(idx)")
        guard let nx = asDouble(cellObj["x"]),
              let ny = asDouble(cellObj["y"]),
              let nw = asDouble(cellObj["w"]),
              let nh = asDouble(cellObj["h"]) else {
            continue
        }
        let cx = max(0.0, min(1.0, nx))
        let cy = max(0.0, min(1.0, ny))
        let cw = max(0.0, min(1.0 - cx, nw))
        let ch = max(0.0, min(1.0 - cy, nh))

        let px = max(0, min(imgW - 1, Int((cx * Double(imgW)).rounded(.down))))
        let py = max(0, min(imgH - 1, Int((cy * Double(imgH)).rounded(.down))))
        let pw = max(2, min(imgW - px, Int((cw * Double(imgW)).rounded())))
        let ph = max(2, min(imgH - py, Int((ch * Double(imgH)).rounded())))

        let stats = analyzeCellPixelStats(rgba: fullRGBA, imgW: imgW, imgH: imgH, px: px, py: py, pw: pw, ph: ph)
        let stdRGB = (stats["std_rgb"] as? Double) ?? 0.0
        let stdLuma = (stats["std_luma"] as? Double) ?? 0.0
        let occupied = (stdRGB >= emptyStdRGB) || (stdLuma >= emptyStdLuma)

        var cellOut: [String: Any] = [
            "id": cellId,
            "occupied": occupied,
            "stats": stats,
        ]

        if !occupied {
            outCells.append(cellOut)
            continue
        }

        guard let cellImg = fullImg.cropping(to: CGRect(x: px, y: py, width: pw, height: ph)) else {
            outCells.append(cellOut)
            continue
        }

        if includeThumbs, let dataURL = encodePNGDataURL(image: cellImg, size: thumbSize) {
            cellOut["crop_data_url"] = dataURL
        }

        if runLabelOCR {
            let lx = max(0, Int((lSubX * Double(pw)).rounded(.down)))
            let ly = max(0, Int((lSubY * Double(ph)).rounded(.down)))
            let lw = max(4, min(pw - lx, Int((lSubW * Double(pw)).rounded())))
            let lh = max(4, min(ph - ly, Int((lSubH * Double(ph)).rounded())))
            if let labelCrop = cellImg.cropping(to: CGRect(x: lx, y: ly, width: lw, height: lh)) {
                var primOCR: [[String: Any]] = []
                if let up = createPaddedUpscaledImage(crop: labelCrop, scale: labelScale, padPx: 14) {
                    primOCR = runSingleCropOCR(image: up, languages: ["zh-Hans"], minHeight: 0.10, topK: 3)
                }
                var altOCR: [[String: Any]] = []
                if let masked = createOutlinedWhiteTextMask(crop: labelCrop, scale: labelScale, padPx: 16, requireDarkOutline: true) {
                    altOCR = runSingleCropOCR(image: masked, languages: ["zh-Hans"], minHeight: 0.10, topK: 3)
                }
                cellOut["label_ocr"] = primOCR
                cellOut["label_ocr_alt"] = altOCR
            }
        }

        let qtyOutlinedCount = (stats["qty_outlined_count"] as? Int) ?? 0
        if runQtyOCR && (alwaysRunQtyOCR || qtyOutlinedCount >= 6) {
            let qx = max(0, Int((qSubX * Double(pw)).rounded(.down)))
            let qy = max(0, Int((qSubY * Double(ph)).rounded(.down)))
            let qw = max(4, min(pw - qx, Int((qSubW * Double(pw)).rounded())))
            let qh = max(4, min(ph - qy, Int((qSubH * Double(ph)).rounded())))
            if let qtyCrop = cellImg.cropping(to: CGRect(x: qx, y: qy, width: qw, height: qh)) {
                var qPrim: [[String: Any]] = []
                if let anchored = createAnchoredQtyImage(crop: qtyCrop, scale: qtyScale, useBinaryMask: false) {
                    qPrim = runSingleCropOCR(image: anchored, languages: ["en-US"], minHeight: 0.12, topK: 3)
                }
                var qAlt: [[String: Any]] = []
                if let anchoredMask = createAnchoredQtyImage(crop: qtyCrop, scale: qtyScale, useBinaryMask: true) {
                    qAlt = runSingleCropOCR(image: anchoredMask, languages: ["en-US"], minHeight: 0.12, topK: 3)
                }
                cellOut["qty_ocr"] = qPrim
                cellOut["qty_ocr_alt"] = qAlt
            }
        }

        if matchMode == "neidan_orb" && !neidanTemplates.isEmpty {
            let orbRect = locateTightBlueOrbRect(image: cellImg)
            if let cellGrid = buildNeidanGrid(from: cellImg, cropRect: orbRect, dim: 36) {
                var bestByItem: [String: (score: Double, category: String, source: String)] = [:]
                for tmpl in neidanTemplates {
                    var bestForEntry = 0.0
                    for g in tmpl.scales {
                        let sc = scoreNeidanPair(cell: cellGrid, tmpl: g)
                        if sc > bestForEntry { bestForEntry = sc }
                    }
                    // Tiny preference for user-learned custom templates when nearly tied
                    let eff = min(1.0, bestForEntry + (tmpl.source == "custom" ? 0.02 : 0.0))
                    if let prev = bestByItem[tmpl.itemName] {
                        if eff > prev.score {
                            bestByItem[tmpl.itemName] = (eff, tmpl.category, tmpl.source)
                        }
                    } else {
                        bestByItem[tmpl.itemName] = (eff, tmpl.category, tmpl.source)
                    }
                }
                let ranked = bestByItem.sorted { $0.value.score > $1.value.score }.prefix(topK)
                cellOut["template_matches"] = ranked.map { (name, info) in
                    [
                        "item_name": name,
                        "category": info.category,
                        "confidence": round4(info.score),
                        "source": info.source,
                    ]
                }
            }
        } else if matchMode == "fabao_icon" && !fabaoTemplates.isEmpty {
            let iconRect = locateTightFabaoRect(image: cellImg, isTemplate: false)
            if let cellGrid = buildFabaoGrid(from: cellImg, cropRect: iconRect, dim: 36) {
                var bestByItem: [String: (score: Double, category: String, source: String)] = [:]
                for tmpl in fabaoTemplates {
                    var bestForEntry = 0.0
                    for g in tmpl.scales {
                        let sc = scoreFabaoPair(cell: cellGrid, tmpl: g)
                        if sc > bestForEntry { bestForEntry = sc }
                    }
                    let eff = min(1.0, bestForEntry + (tmpl.source == "custom" ? 0.02 : 0.0))
                    if let prev = bestByItem[tmpl.itemName] {
                        if eff > prev.score {
                            bestByItem[tmpl.itemName] = (eff, tmpl.category, tmpl.source)
                        }
                    } else {
                        bestByItem[tmpl.itemName] = (eff, tmpl.category, tmpl.source)
                    }
                }
                let ranked = bestByItem.sorted { $0.value.score > $1.value.score }.prefix(topK)
                cellOut["template_matches"] = ranked.map { (name, info) in
                    [
                        "item_name": name,
                        "category": info.category,
                        "confidence": round4(info.score),
                        "source": info.source,
                    ]
                }
            }
        }

        outCells.append(cellOut)
    }

    return okResponse([
        "width": imgW,
        "height": imgH,
        "templates_loaded": matchMode == "neidan_orb" ? neidanTemplates.count : fabaoTemplates.count,
        "cells": outCells,
    ])
}

func handleDetectGridLayout(_ req: [String: Any]) -> [String: Any] {
    let imagePath = asString(req["image_path"])
    if imagePath.isEmpty {
        return errResponse("Missing image_path", code: "invalid_params")
    }
    guard let loaded = loadCGImage(path: imagePath) else {
        return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
    }
    let fullImg = loaded.image
    let imgW = loaded.width
    let imgH = loaded.height
    guard let fullRGBA = renderRGBABuffer(image: fullImg, width: imgW, height: imgH, quality: .none) else {
        return errResponse("Failed to render RGBA buffer", code: "image_render_failed")
    }

    let regions = parseNormRects(req["regions"])
    var gridResults: [String: Any] = [:]
    if regions.isEmpty {
        gridResults["full"] = detectBeigeGridInRegion(
            rgba: fullRGBA, imgW: imgW, imgH: imgH, rx: 0, ry: 0, rw: imgW, rh: imgH
        )
    } else {
        for reg in regions {
            let rx = max(0, min(imgW - 1, Int((reg.x * Double(imgW)).rounded(.down))))
            let ry = max(0, min(imgH - 1, Int((reg.y * Double(imgH)).rounded(.down))))
            let rw = max(1, min(imgW - rx, Int((reg.w * Double(imgW)).rounded())))
            let rh = max(1, min(imgH - ry, Int((reg.h * Double(imgH)).rounded())))
            gridResults[reg.name] = detectBeigeGridInRegion(
                rgba: fullRGBA, imgW: imgW, imgH: imgH, rx: rx, ry: ry, rw: rw, rh: rh
            )
        }
    }

    let rois = parseNormRects(req["rois"])
    var ocrOut: [String: [[String: Any]]] = [:]
    if !rois.isEmpty {
        do {
            ocrOut = try runOCR(on: fullImg, rois: rois)
        } catch {
            return errResponse("Vision OCR error: \(error.localizedDescription)", code: "ocr_failed")
        }
    }

    return okResponse([
        "width": imgW,
        "height": imgH,
        "grids": gridResults,
        "ocr": ocrOut,
    ])
}

// MARK: - Command Dispatch

func handleCommand(_ req: [String: Any]) -> [String: Any] {
    let cmd = asString(req["cmd"])
    switch cmd {

    case "ping":
        return okResponse(["version": HELPER_VERSION])

    case "session_state":
        let fm = liveFrontmostApp()
        return okResponse([
            "screen_locked": isScreenLocked(),
            "screen_recording": CGPreflightScreenCaptureAccess(),
            "accessibility": AXIsProcessTrusted(),
            "frontmost_pid": fm.pid,
            "frontmost_bundle_id": fm.bundleId,
            "frontmost_name": fm.name,
        ])

    case "find_window":
        let bundleId = asString(req["bundle_id"])
        let ownerFallback = asString(req["owner_fallback"])
        if bundleId.isEmpty && ownerFallback.isEmpty {
            return errResponse("Provide bundle_id or owner_fallback", code: "invalid_params")
        }
        guard let win = queryLargestWindow(bundleId: bundleId, ownerFallback: ownerFallback) else {
            return okResponse(["found": false])
        }
        return okResponse([
            "found": true,
            "pid": Int(win.pid),
            "window_id": win.windowId,
            "owner": win.owner,
            "title": win.title,
            "bounds": [
                "x": round2(win.x),
                "y": round2(win.y),
                "w": round2(win.w),
                "h": round2(win.h),
            ],
            "is_onscreen": win.isOnscreen,
            "is_minimized": win.isMinimized,
            "scale": round2(win.scale),
        ])

    case "activate_app":
        guard let pidInt = asInt(req["pid"]), pidInt > 0 else {
            return errResponse("Missing or invalid pid", code: "invalid_params")
        }
        let pid = pid_t(pidInt)
        let waitMs = max(0, asInt(req["wait_ms"], default: 400) ?? 400)
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else {
            return errResponse("Application with pid \(pidInt) not found", code: "app_not_found")
        }
        let isFrontmost = forceActivateApplication(app, waitMs: waitMs)
        let win = queryLargestWindow(pidFilter: pid)
        let boundsDict: [String: Any]
        let isOnscreen: Bool
        if let w = win {
            boundsDict = [
                "x": round2(w.x),
                "y": round2(w.y),
                "w": round2(w.w),
                "h": round2(w.h),
            ]
            isOnscreen = w.isOnscreen
        } else {
            boundsDict = ["x": 0.0, "y": 0.0, "w": 0.0, "h": 0.0]
            isOnscreen = false
        }
        return okResponse([
            "is_frontmost": isFrontmost,
            "is_onscreen": isOnscreen,
            "bounds": boundsDict,
        ])

    case "restore_app":
        guard let pidInt = asInt(req["pid"]), pidInt > 0 else {
            return errResponse("Missing or invalid pid", code: "invalid_params")
        }
        if let app = NSRunningApplication(processIdentifier: pid_t(pidInt)), !app.isTerminated {
            let ok = forceActivateApplication(app, waitMs: 200)
            return okResponse(["restored": ok])
        }
        return okResponse(["restored": false])

    case "capture":
        guard let wid = asInt(req["window_id"]), wid > 0 else {
            return errResponse("Missing or invalid window_id", code: "invalid_params")
        }
        let outputPath = asString(req["output_path"])
        if outputPath.isEmpty {
            return errResponse("Missing output_path", code: "invalid_params")
        }
        let outUrl = URL(fileURLWithPath: outputPath)
        let parentDir = outUrl.deletingLastPathComponent()
        do {
            try FileManager.default.createDirectory(at: parentDir, withIntermediateDirectories: true)
        } catch {
            return errResponse("Failed to create output directory: \(error.localizedDescription)", code: "io_error")
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        proc.arguments = ["-x", "-o", "-l", String(wid), outputPath]
        let errPipe = Pipe()
        proc.standardError = errPipe
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            return errResponse("Failed to run screencapture: \(error.localizedDescription)", code: "capture_failed")
        }
        if proc.terminationStatus != 0 {
            let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            return errResponse("screencapture exited \(proc.terminationStatus): \(errText.trimmingCharacters(in: .whitespacesAndNewlines))", code: "capture_failed")
        }
        guard let src = CGImageSourceCreateWithURL(outUrl as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let w = asInt(props[kCGImagePropertyPixelWidth]),
              let h = asInt(props[kCGImagePropertyPixelHeight]) else {
            return errResponse("Captured file missing or unreadable PNG", code: "capture_failed")
        }
        return okResponse([
            "output_path": outputPath,
            "width": w,
            "height": h,
        ])

    case "click":
        guard let x = asDouble(req["x"]), let y = asDouble(req["y"]) else {
            return errResponse("Missing x or y", code: "invalid_params")
        }
        let holdMs = max(10, asInt(req["hold_ms"], default: 70) ?? 70)
        let pt = CGPoint(x: x, y: y)
        let src = CGEventSource(stateID: .hidSystemState)
        CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)
        CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: Double(holdMs) / 1000.0)
        CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
        return okResponse()

    case "drag":
        guard let x1 = asDouble(req["x1"]), let y1 = asDouble(req["y1"]),
              let x2 = asDouble(req["x2"]), let y2 = asDouble(req["y2"]) else {
            return errResponse("Missing drag coordinates x1,y1,x2,y2", code: "invalid_params")
        }
        let steps = max(2, asInt(req["steps"], default: 18) ?? 18)
        let durationMs = max(50, asInt(req["duration_ms"], default: 320) ?? 320)
        let holdEndMs = max(0, asInt(req["hold_end_ms"], default: 120) ?? 120)

        let p1 = CGPoint(x: x1, y: y1)
        let p2 = CGPoint(x: x2, y: y2)
        let src = CGEventSource(stateID: .hidSystemState)

        CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p1, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)
        CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: p1, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.05)

        let stepSleep = (Double(durationMs) / 1000.0) / Double(steps)
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            let cur = CGPoint(x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t)
            CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: cur, mouseButton: .left)?.post(tap: .cghidEventTap)
            Thread.sleep(forTimeInterval: stepSleep)
        }
        if holdEndMs > 0 {
            Thread.sleep(forTimeInterval: Double(holdEndMs) / 1000.0)
        }
        CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: p2, mouseButton: .left)?.post(tap: .cghidEventTap)
        return okResponse()

    case "ocr":
        let imagePath = asString(req["image_path"])
        if imagePath.isEmpty {
            return errResponse("Missing image_path", code: "invalid_params")
        }
        guard let loaded = loadCGImage(path: imagePath) else {
            return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
        }
        var rois = parseNormRects(req["rois"])
        if rois.isEmpty {
            rois = [NormRect(name: "full", x: 0.0, y: 0.0, w: 1.0, h: 1.0)]
        }
        do {
            let res = try runOCR(on: loaded.image, rois: rois)
            return okResponse([
                "width": loaded.width,
                "height": loaded.height,
                "results": res,
            ])
        } catch {
            return errResponse("Vision OCR error: \(error.localizedDescription)", code: "ocr_failed")
        }

    case "sample_pixels":
        let imagePath = asString(req["image_path"])
        if imagePath.isEmpty {
            return errResponse("Missing image_path", code: "invalid_params")
        }
        let regions = parseNormRects(req["regions"])
        if regions.isEmpty {
            return errResponse("Missing or empty regions", code: "invalid_params")
        }
        guard let loaded = loadCGImage(path: imagePath) else {
            return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
        }
        guard let stats = samplePixels(on: loaded.image, regions: regions) else {
            return errResponse("Failed to render RGBA bitmap", code: "pixel_sample_failed")
        }
        return okResponse([
            "width": loaded.width,
            "height": loaded.height,
            "regions": stats,
        ])

    case "detect_close_buttons":
        let imagePath = asString(req["image_path"])
        if imagePath.isEmpty {
            return errResponse("Missing image_path", code: "invalid_params")
        }
        guard let loaded = loadCGImage(path: imagePath) else {
            return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
        }
        let buttons = detectCloseButtons(on: loaded.image)
        return okResponse([
            "width": loaded.width,
            "height": loaded.height,
            "close_buttons": buttons,
        ])

    case "inspect_image":
        let imagePath = asString(req["image_path"])
        if imagePath.isEmpty {
            return errResponse("Missing image_path", code: "invalid_params")
        }
        guard let loaded = loadCGImage(path: imagePath) else {
            return errResponse("Failed to load image: \(imagePath)", code: "image_load_failed")
        }
        let rois = parseNormRects(req["rois"])
        let regions = parseNormRects(req["regions"])
        let wantCloseButtons = (req["detect_close_buttons"] as? Bool)
            ?? ((req["detect_close_buttons"] as? NSNumber)?.boolValue ?? false)

        var ocrOut: [String: [[String: Any]]] = [:]
        if !rois.isEmpty {
            do {
                ocrOut = try runOCR(on: loaded.image, rois: rois)
            } catch {
                return errResponse("Vision OCR error: \(error.localizedDescription)", code: "ocr_failed")
            }
        }
        var regOut: [String: [String: Double]] = [:]
        if !regions.isEmpty {
            guard let stats = samplePixels(on: loaded.image, regions: regions) else {
                return errResponse("Failed to render RGBA bitmap", code: "pixel_sample_failed")
            }
            regOut = stats
        }
        var payload: [String: Any] = [
            "width": loaded.width,
            "height": loaded.height,
            "ocr": ocrOut,
            "regions": regOut,
        ]
        if wantCloseButtons {
            payload["close_buttons"] = detectCloseButtons(on: loaded.image)
        }
        return okResponse(payload)

    case "detect_grid_layout":
        return handleDetectGridLayout(req)

    case "parse_inventory_cells":
        return handleParseInventoryCells(req)

    case "notify_macos":
        let title = asString(req["title"], default: "梦幻摆摊监控")
        let subtitle = asString(req["subtitle"], default: "")
        let body = asString(req["body"], default: "")
        let sound = asString(req["sound"], default: "")
        if body.isEmpty {
            return errResponse("Missing notification body", code: "invalid_params")
        }
        let script = """
        on run argv
            set msgBody to item 1 of argv
            set msgTitle to item 2 of argv
            set msgSub to item 3 of argv
            set msgSound to item 4 of argv
            if msgSound is not "" then
                display notification msgBody with title msgTitle subtitle msgSub sound name msgSound
            else
                display notification msgBody with title msgTitle subtitle msgSub
            end if
        end run
        """
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", script, "--", body, title, subtitle, sound]
        let errPipe = Pipe()
        proc.standardError = errPipe
        do {
            try proc.run()
            proc.waitUntilExit()
        } catch {
            return errResponse("Failed to launch osascript: \(error.localizedDescription)", code: "notify_failed")
        }
        if proc.terminationStatus != 0 {
            let errText = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            return errResponse("osascript exited \(proc.terminationStatus): \(errText.trimmingCharacters(in: .whitespacesAndNewlines))", code: "notify_failed")
        }
        return okResponse()

    default:
        return errResponse("Unknown cmd: \(cmd)", code: "unknown_command")
    }
}

func processLine(_ line: String) {
    autoreleasepool {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return }
        guard let data = trimmed.data(using: .utf8) else {
            emitJSON(errResponse("Invalid UTF-8 input", code: "invalid_json"))
            return
        }
        do {
            guard let obj = try JSONSerialization.jsonObject(with: data, options: []) as? [String: Any] else {
                emitJSON(errResponse("JSON root must be an object", code: "invalid_json"))
                return
            }
            let resp = handleCommand(obj)
            emitJSON(resp)
        } catch {
            emitJSON(errResponse("JSON parse error: \(error.localizedDescription)", code: "invalid_json"))
        }
    }
}

// MARK: - CLI Entrypoint

let args = CommandLine.arguments
if args.count >= 2 && args[1] == "--serve" {
    while let line = readLine(strippingNewline: true) {
        processLine(line)
    }
    exit(0)
} else if args.count >= 3 && args[1] == "--once" {
    processLine(args[2])
    exit(0)
} else {
    fputs("Usage: mhxy_helper --serve | --once '<json>'\n", stderr)
    exit(2)
}
