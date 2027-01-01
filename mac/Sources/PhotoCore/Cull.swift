// Choosing the best of many photos: what belongs together, which shot is the sharpest and best lit, and what is wrong with the rest.
import Foundation

private func at(_ list: [Double], _ k: Double) -> Double { let s = list.sorted(), i = k * Double(s.count - 1), f = Int(i); return s[f] + (s[min(s.count - 1, f + 1)] - s[f]) * (i - Double(f)) }

private func soften(_ v: [Double], _ w: Int, _ h: Int, _ sigma: Double) -> [Double] {
    let r = Int((3 * sigma).rounded(.up)), k = (-r...r).map { exp(-Double($0 * $0) / (2 * sigma * sigma)) }, sum = k.reduce(0, +)
    func pass(_ from: [Double], _ n: Int, _ m: Int, _ step: Int, _ next: Int) -> [Double] {
        var out = [Double](repeating: 0, count: from.count)
        for y in 0..<m { for x in 0..<n { var t = 0.0; for i in -r...r { t += k[i + r] * from[y * next + min(n - 1, max(0, x + i)) * step] }; out[y * next + x * step] = t / sum } }
        return out
    }
    return pass(pass(v, w, h, 1, w), h, w, w, 1)
}

private let TILES = 10, SIDE = 40, SHIFT = 4, INNER = SIDE - 2 * SHIFT, AREAS = 4
public struct Shot: Sendable {
    public var sharp, high, full: Double, shape, tint: [Double], time: Double?, shut: Bool
    public init(sharp: Double, high: Double, full: Double, shape: [Double] = [], tint: [Double] = [], time: Double? = nil, shut: Bool = false) { self.sharp = sharp; self.high = high; self.full = full; self.shape = shape; self.tint = tint; self.time = time; self.shut = shut }
}
/// The colour of each area without its brightness, so a darker shot of the same scene still matches.
private func tintOf(_ ink: [Double], _ n: Int) -> [Double] {
    let k = Double(AREAS * AREAS) / Double(255 * n)
    return ink.indices.map { i in let a = i - i % 3; return (ink[i] * k + 0.05) / ((ink[a] + ink[a + 1] + ink[a + 2]) * k + 0.15) }
}
/// Measures one photo, best about 640 pixels long: how sharp it is, its light, and its rough shapes.
public func look(_ rgba: [UInt8], _ w: Int, _ h: Int) -> Shot {
    let n = w * h
    var v = [Double](repeating: 0, count: n), cell = [Double](repeating: 0, count: SIDE * SIDE), count = cell, full = 0, ink = [Double](repeating: 0, count: AREAS * AREAS * 3)
    for i in 0..<n {
        let r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2]
        v[i] = (0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b)) / 255
        full += (r > 251 ? 1 : 0) + (g > 251 ? 1 : 0) + (b > 251 ? 1 : 0)
        let c = i / w * SIDE / h * SIDE + i % w * SIDE / w
        cell[c] += v[i]; count[c] += 1
        let a = (i / w * AREAS / h * AREAS + i % w * AREAS / w) * 3
        ink[a] += Double(r); ink[a + 1] += Double(g); ink[a + 2] += Double(b)
    }
    // Blur takes fine detail away and leaves coarse detail, whatever the photo shows. Shake does so in one direction, so the weaker one counts.
    let fine = soften(v, w, h, 0.7), coarse = soften(v, w, h, 2.2)
    var sums = [Double](repeating: 0, count: TILES * TILES * 5)
    if w > 1 { for y in 1..<max(1, h) { for x in 1..<w {
        let i = y * w + x, t = (y * TILES / h * TILES + x * TILES / w) * 5
        func add(_ k: Int, _ d: Double) { sums[t + k] += d * d }
        add(0, fine[i] - fine[i - 1]); add(1, fine[i] - fine[i - w]); add(2, coarse[i] - coarse[i - 1]); add(3, coarse[i] - coarse[i - w]); sums[t + 4] += 1
    } } }
    var ratio: [Double] = [], detail: [Double] = []
    for t in stride(from: 0, to: sums.count, by: 5) {
        let k = max(1, sums[t + 4]), a = sums[t] / k, b = sums[t + 1] / k, c = sums[t + 2] / k, d = sums[t + 3] / k
        ratio.append(min((a + 1e-6) / (c + 2e-5), (b + 1e-6) / (d + 2e-5))); detail.append(c + d)
    }
    // The sharpest busy parts, so a soft background or an empty sky is fine, together with the middle, where the subject usually is.
    let busy = max(at(detail, 0.5), detail.max()! * 0.05), sharpest = at(ratio.indices.filter { detail[$0] >= busy }.map { ratio[$0] }, 0.8)
    var middle = 0.0, weight = 1e-9
    for i in ratio.indices {
        let y = (Double(i / TILES) - 4.5) / 2.6, x = (Double(i % TILES) - 4.5) / 2.6, g = exp(-(y * y + x * x) / 2) * detail[i].squareRoot() + 1e-12
        middle += ratio[i] * g; weight += g
    }
    for i in cell.indices { cell[i] = ((count[i] > 0 ? cell[i] / Double(count[i]) : 0) + 0.01).squareRoot() }
    let wide = soften(cell, SIDE, SIDE, 5)
    return Shot(sharp: (log(sharpest) + log(middle / weight)) / 2, high: at(v, 0.98), full: Double(full) / Double(3 * n), shape: zip(cell, wide).map { $0 - $1 }, tint: tintOf(ink, n))
}

private func part(_ shape: [Double], _ dx: Int, _ dy: Int) -> [Double] {
    var out = [Double](repeating: 0, count: INNER * INNER), mean = 0.0, square = 0.0
    for y in 0..<INNER { for x in 0..<INNER { let q = shape[(y + dy) * SIDE + x + dx]; out[y * INNER + x] = q; mean += q; square += q * q } }
    mean /= Double(out.count)
    let spread = max(0, square / Double(out.count) - mean * mean).squareRoot() + 0.008
    return out.map { ($0 - mean) / spread }
}
private func middleOf(_ s: Shot) -> [Double] { part(s.shape, SHIFT, SHIFT) }
private func shifts(_ s: Shot) -> [[Double]] { let n = 2 * SHIFT + 1; return (0..<n * n).map { part(s.shape, $0 % n, $0 / n) } }
private func fit(_ one: [Double], _ all: [[Double]]) -> Double { all.map { two in var s = 0.0; for i in one.indices { s += one[i] * two[i] }; return s / Double(one.count) }.max()! }
/// How alike the shapes in two photos are, at the best small shift: 1 is the same picture.
public func alike(_ a: Shot, _ b: Shot) -> Double { fit(middleOf(a), shifts(b)) }

private let SAME = 0.38, TINT = 0.05, NEAR = 20, LATER = 600.0
private func tintGap(_ a: Shot, _ b: Shot) -> Double { zip(a.tint, b.tint).reduce(0) { $0 + abs($1.0 - $1.1) } / Double(a.tint.count) }
/// Puts photos of one scene together. `shots` are in the order they were taken, with `time` in seconds when it is known.
public func group(_ shots: [Shot]) -> [[Int]] {
    let middles = shots.map(middleOf)
    var groups: [[Int]] = []
    for (i, s) in shots.enumerated() {
        let all = shifts(s)
        var best: Int?, most = SAME
        for (k, g) in groups.enumerated() {
            let last = g.last!
            if i - last > NEAR || tintGap(s, shots[last]) > TINT { continue }
            if let a = s.time, let b = shots[last].time, abs(a - b) > LATER { continue }
            let near = g.suffix(4), score = near.reduce(0) { $0 + fit(middles[$1], all) } / Double(near.count)
            if score >= most { most = score; best = k }
        }
        if let best { groups[best].append(i) } else { groups.append([i]) }
    }
    return groups
}

private let BLURRY = 0.57, DARK = 0.43, BRIGHT = 0.08
/// Which shot of a group to keep, and a note for each. `shut` is true when somebody has their eyes closed.
public func choose(_ shots: [Shot]) -> (keep: Int, notes: [String]) {
    let least = shots.map(\.full).min() ?? 0, high = shots.map(\.high).max() ?? 0
    // Each fault as a loss of sharpness of the same weight, so the largest one names the shot.
    func over(_ s: Shot) -> Double { 8 * max(0, s.full - least - 0.005) }
    func under(_ s: Shot) -> Double { 6 * max(0, 0.55 * high - s.high) }
    func score(_ s: Shot) -> Double { s.sharp - over(s) - under(s) - (s.shut ? 3 : 0) }
    let keep = shots.indices.reduce(0) { score(shots[$1]) > score(shots[$0]) ? $1 : $0 }, top = shots[keep]
    return (keep, shots.enumerated().map { i, s in
        if i == keep { return s.shut ? "Eyes closed" : s.sharp < BLURRY ? "Blurry" : s.high < DARK ? "Dark" : s.full > BRIGHT ? "Very bright" : "" }
        if s.shut && !top.shut { return "Eyes closed" }
        let worst = [(top.sharp - s.sharp, "Less sharp"), (over(s) - over(top), "Too bright"), (under(s) - under(top), "Too dark")].max { $0.0 < $1.0 }!
        return worst.0 > 0.3 ? worst.1 : "Similar"
    })
}
