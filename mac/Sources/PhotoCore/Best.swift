// What a photo needs to look its best, worked out with plain maths. The same as src/best.mjs.
import Foundation

/// A straight edge in a photo, measured from its middle, where the long side is 1.
private struct Edge { let x, y, length: Double }
/// Neighbouring pixels whose edges point the same way, joined, and kept when they form something long and thin.
private func edges(_ rgba: [UInt8], _ w: Int, _ h: Int) -> [Edge] {
    let n = w * h, long = Double(max(w, h))
    var grey = [Float](repeating: 0, count: n), strength = grey, way = grey
    for i in 0..<n { grey[i] = Float((Double(rgba[i * 4]) * 0.3 + Double(rgba[i * 4 + 1]) * 0.59 + Double(rgba[i * 4 + 2]) * 0.11)) }
    grey = boxBlur(grey, w, h, 1)
    if w < 3 || h < 3 { return [] }
    for y in 1..<h - 1 { for x in 1..<w - 1 {
        let i = y * w + x, dx = Double(grey[i + 1]) - Double(grey[i - 1]), dy = Double(grey[i + w]) - Double(grey[i - w])
        strength[i] = Float((dx * dx + dy * dy).squareRoot()); way[i] = Float(atan2(dy, dx))
    } }
    let need = max(6, strength.sorted()[Int(Double(n) * 0.8)])
    var used = [Bool](repeating: false, count: n), out: [Edge] = []
    for s in (0..<n).filter({ strength[$0] > need }).sorted(by: { strength[$0] != strength[$1] ? strength[$0] > strength[$1] : $0 < $1 }) where !used[s] {
        var line = [s], k = 0, sx = cos(Double(way[s])), sy = sin(Double(way[s]))
        used[s] = true
        while k < line.count {
            let i = line[k], mean = atan2(sy, sx)
            k += 1
            for dy in -1...1 { for dx in -1...1 {
                let j = i + dy * w + dx // the outermost pixels have no strength, so this never leaves the photo
                if used[j] || strength[j] <= need { continue }
                let a = Double(way[j]), d = abs(a - mean)
                if min(d, 2 * .pi - d) < 0.3 { used[j] = true; line.append(j); sx += cos(a); sy += sin(a) }
            } }
        }
        if Double(line.count) < long * 0.04 { continue }
        var mx = 0.0, my = 0.0, all = 0.0, xx = 0.0, xy = 0.0, yy = 0.0
        for i in line { let m = Double(strength[i]); mx += Double(i % w) * m; my += Double(i / w) * m; all += m }
        mx /= all; my /= all
        for i in line { let m = Double(strength[i]), x = Double(i % w) - mx, y = Double(i / w) - my; xx += x * x * m; xy += x * y * m; yy += y * y * m }
        let t = 0.5 * atan2(2 * xy, xx - yy), c = cos(t), s = sin(t)
        var low = 0.0, high = 0.0
        for i in line { let u = (Double(i % w) - mx) * c + (Double(i / w) - my) * s; low = min(low, u); high = max(high, u) }
        let length = high - low, thick = (max(0, xx * s * s - 2 * xy * s * c + yy * c * c) / all).squareRoot()
        if length >= long * 0.045 && thick <= max(1.3, length * 0.02) { out.append(Edge(x: c, y: s, length: length / long)) }
    }
    return out
}

/// How far to turn a photo so that it stands straight, in degrees. 0 when its edges do not prove that it is crooked.
public func straighten(_ rgba: [UInt8], _ w: Int, _ h: Int) -> Double {
    let lines = edges(rgba, w, h).map { (way: atan2($0.y, $0.x) * 180 / .pi, length: $0.length) }
    func off(_ v: Double) -> Double { abs(v - 180 * (v / 180 + 0.5).rounded(.down)) }
    func score(_ angle: Double, _ width: Double) -> (best: Double, sum: Double, count: Int) {
        var up = 0.0, flat = 0.0, count = 0
        for l in lines {
            let e = off(l.way + angle), f = off(l.way + angle - 90)
            up += l.length * exp(-f * f / width / width); flat += l.length * exp(-e * e / width / width)
            if min(e, f) < 1.2 { count += 1 }
        }
        return (up + 0.6 * flat, up + flat, count) // level lines count less, because a road or a roof seen from the side is not level
    }
    func search(_ from: Int, _ to: Int, _ step: Double, _ width: Double) -> Double {
        var best = -1.0, at = 0.0
        for k in from...to { let a = Double(k) * step, v = score(a, width).best * (1 - 0.008 * abs(a)); if v > best { best = v; at = a } }
        return at
    }
    let rough = Int((search(-30, 30, 0.5, 1.5) * 10).rounded()), tenth = search(rough - 8, rough + 8, 0.1, 0.8), angle = (tenth * 10).rounded() / 10
    let s = score(angle, 0.8), next = (-30...30).map { Double($0) * 0.5 }.filter { abs($0 - angle) > 2.5 }.map { score($0, 0.8).best }.max()!
    // A bigger turn needs more proof.
    return abs(angle) >= 0.7 && s.count >= 4 && s.sum >= 0.5 + 0.03 * abs(angle) && s.best > next ? angle : 0
}

public typealias Setting = (key: WritableKeyPath<Tone, Double>, value: Double)
/// Light, haze and colour cast, each as the sliders that mend it. Empty when there is nothing to mend.
public struct LightFixes { public var light: [Setting] = [], haze: [Setting] = [], cast: [Setting] = [] }
public func fixLight(_ rgba: [UInt8]) -> LightFixes {
    var out = LightFixes()
    let n = rgba.count / 4
    if n == 0 { return out }
    var light = [Float](repeating: 0, count: n), least = [UInt8](repeating: 0, count: n)
    for i in 0..<n { let r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2]; light[i] = Float((Double(r) * 0.3 + Double(g) * 0.59 + Double(b) * 0.11) / 255); least[i] = min(r, g, b) }
    let order = light.sorted()
    func at(_ share: Double) -> Double { Double(order[min(n - 1, Int(Double(n) * share))]) }
    let low = at(0.02), middle = at(0.5), high = at(0.98), fine = low < 0.08 && high > 0.85 && middle > 0.22 && middle < 0.72
    // Without bright parts a photo got too little light, so open it up first, by at most one and a half stops. What is still dark then is dark on purpose.
    let gain = min(pow(2, 1.5 / 2.2), max(1, 0.88 / max(0.01, high))), lifted = gain == 1 ? rgba : rgba.enumerated().map { i, v in i % 4 == 3 ? v : UInt8(round(half: min(255, Double(v) * gain))) }
    guard let t = autoTone(lifted) else { return out }
    let brightness = t.brightness > 0 ? Double(round(half: t.brightness * clamp((1 - high * gain) / 0.35))) : t.brightness
    let set: [Setting] = [(\.exposure, Double(round(half: 50 * 2.2 * log2(gain)))), (\.brightness, brightness), (\.contrast, t.contrast), (\.highlights, t.highlights), (\.shadows, t.shadows), (\.vibrance, t.vibrance)]
    if !fine && set.contains(where: { $0.value != 0 }) { out.light = set }
    // Thick haze leaves no dark pixel at all, and then the usual limit of 40 is too shy.
    let veil = Double(least.sorted()[n / 50]) / 255
    if t.dehaze > 0 { out.haze = [(\.dehaze, t.dehaze < 40 ? t.dehaze : Double(round(half: min(80, 40 + max(0, veil - 0.4) * 150))))] }
    // A colour cast shows in the bright, pale parts. Without enough of those, colours stay.
    let from = at(0.85)
    var sum = RGB(repeating: 0), count = 0.0
    for i in 0..<n where Double(light[i]) >= from {
        let c = RGB(Double(rgba[i * 4]), Double(rgba[i * 4 + 1]), Double(rgba[i * 4 + 2])) / 255
        if c.min() <= 0.97 && (c.max() - c.min()) / max(0.01, c.max()) <= 0.45 { sum += c; count += 1 }
    }
    if count > Double(n) * 0.05 {
        let c = sum / count
        if (c.max() - c.min()) / c.max() > 0.2 { let w = neutralise(c); out.cast = [(\.warmth, Double(round(half: w.warmth * 0.6))), (\.tint, Double(round(half: w.tint * 0.6)))] }
    }
    return out
}
