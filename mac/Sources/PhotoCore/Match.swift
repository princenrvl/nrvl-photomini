// Gives one photo the colours and mood of another, as a filter table.
import Foundation

private func linear(_ v: Double) -> Double { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
private func curved(_ v: Double) -> Double { v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055 }
/// Oklab (Björn Ottosson): lightness on its own, and two colour axes that look evenly spaced.
public func toLab(_ c: RGB) -> RGB {
    let r = linear(c.x), g = linear(c.y), b = linear(c.z)
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return RGB(0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s)
}
public func fromLab(_ c: RGB) -> RGB {
    let l = pow(c.x + 0.3963377774 * c.y + 0.2158037573 * c.z, 3), m = pow(c.x - 0.1055613458 * c.y - 0.0638541728 * c.z, 3), s = pow(c.x - 0.0894841775 * c.y - 1.291485548 * c.z, 3)
    let r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    return RGB(clamp(curved(clamp(r))), clamp(curved(clamp(g))), clamp(curved(clamp(b))))
}
private func weights(_ L: Double) -> RGB { var w = RGB(); for (i, c) in [0.25, 0.55, 0.85].enumerated() { let d = (L - c) / 0.17; w[i] = exp(-(d * d)) + 1e-4 }; return w }

private struct Mood { var share: [Double], a = RGB(), b = RGB(), spread = RGB() } // one number for the dark, middle and bright parts
/// Lightness as a histogram, and the average colour and spread of the dark, middle and bright parts.
private func measure(_ rgba: [UInt8]) -> Mood {
    var count = [Double](repeating: 0, count: 256), n = RGB(), a = RGB(), b = RGB(), aa = RGB(), bb = RGB()
    for i in stride(from: 0, to: rgba.count, by: 4) where rgba[i + 3] >= 128 {
        let c = toLab(RGB(Double(rgba[i]), Double(rgba[i + 1]), Double(rgba[i + 2])) / 255), w = weights(c.x)
        count[round(half: clamp(c.x) * 255)] += 1
        n += w; a += w * c.y; b += w * c.z; aa += w * c.y * c.y; bb += w * c.z * c.z
    }
    var total = 0.0
    let sums = count.map { total += $0; return total }
    var m = Mood(share: sums.map { $0 / (total == 0 ? 1 : total) })
    if n.x > 0 { m.a = a / n; m.b = b / n; let v = aa / n - m.a * m.a + bb / n - m.b * m.b; for i in 0..<3 { m.spread[i] = max(0, v[i]).squareRoot() } }
    return m
}
/// A table with `n` steps for each colour that turns `source` into the mood of `wanted`.
public func matchTable(_ source: [UInt8], _ wanted: [UInt8], _ n: Int = 33) -> [Float] {
    let from = measure(source), to = measure(wanted)
    func blend(_ v: RGB, _ w: RGB) -> Double { (v * w).sum() / w.sum() }
    // Where each lightness should go so both photos share the same spread of light, eased so nothing turns into bands.
    let raw = (0..<256).map { i in 0.75 * Double(to.share.firstIndex { $0 >= from.share[i] - 1e-9 } ?? 255) / 255 + 0.25 * Double(i) / 255 }
    let smooth = raw.indices.map { i in let near = raw[max(0, i - 14)...min(255, i + 14)]; return near.reduce(0, +) / Double(near.count) }
    var light = [smooth[0]]
    for i in 1..<256 { light.append(light[i - 1] + clamp(smooth[i] - smooth[i - 1], 0.3 / 255, 2.4 / 255)) }
    let shift = smooth.indices.reduce(0.0) { $0 + (smooth[$1] - light[$1]) * (from.share[$1] - ($1 > 0 ? from.share[$1 - 1] : 0)) } // the photo's own tones decide where the line sits
    func lightAt(_ L: Double) -> Double { let f = clamp(L) * 255, i = min(254, Int(f)); return clamp(light[i] + (light[i + 1] - light[i]) * (f - Double(i)) + shift) }
    var table = [Float](repeating: 1, count: n * n * n * 4), at = 0
    for b in 0..<n { for g in 0..<n { for r in 0..<n {
        let c = toLab(RGB(Double(r), Double(g), Double(b)) / Double(n - 1)), out = lightAt(c.x), w = weights(c.x), v = weights(out)
        let k = clamp((blend(to.spread, v) + 0.004) / (blend(from.spread, w) + 0.004), 0.1, 1.8)
        let p = fromLab(RGB(out, (c.y - blend(from.a, w)) * k + blend(to.a, v), (c.z - blend(from.b, w)) * k + blend(to.b, v)))
        for i in 0..<3 { table[at + i] = Float(p[i]) }
        at += 4
    } } }
    return table
}
