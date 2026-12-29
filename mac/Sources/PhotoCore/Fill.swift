// Fills a hole with matching texture from the rest of the picture (PatchMatch, Barnes et al. 2009, from coarse to fine).
import Foundation

private let R = 3 // patches are 7 x 7
private struct Layer { var rgb: [Float], hole: [Bool], w: Int, h: Int }

private func half(_ l: Layer) -> Layer {
    let hw = (l.w + 1) / 2, hh = (l.h + 1) / 2
    var out = Layer(rgb: [Float](repeating: 0, count: hw * hh * 3), hole: [Bool](repeating: false, count: hw * hh), w: hw, h: hh)
    for y in 0..<hh { for x in 0..<hw {
        let to = y * hw + x
        var sum = [0.0, 0.0, 0.0], n = 0
        for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            let i = min(l.h - 1, y * 2 + dy) * l.w + min(l.w - 1, x * 2 + dx)
            if l.hole[i] { out.hole[to] = true; continue }
            n += 1
            for c in 0..<3 { sum[c] += Double(l.rgb[i * 3 + c]) }
        }
        if n > 0 { for c in 0..<3 { out.rgb[to * 3 + c] = Float(sum[c] / Double(n)) } }
    } }
    return out
}
public func grown(_ hole: [Bool], _ w: Int, _ h: Int, _ r: Int) -> [Bool] {
    func pass(_ from: [Bool], _ n: Int, _ lines: Int, _ step: Int, _ jump: Int) -> [Bool] {
        var to = [Bool](repeating: false, count: from.count)
        for l in 0..<lines {
            let at = l * jump
            var last = -1_000_000_000
            for i in 0..<n { if from[at + i * step] { last = i }; if i - last <= r { to[at + i * step] = true } }
            last = 1_000_000_000
            for i in stride(from: n - 1, through: 0, by: -1) { if from[at + i * step] { last = i }; if last - i <= r { to[at + i * step] = true } }
        }
        return to
    }
    return pass(pass(hole, w, h, 1, w), h, w, w, 1)
}
/// A first guess: colours creep in from the edge, one ring at a time.
private func creep(_ l: inout Layer) {
    let w = l.w, h = l.h
    var left = l.hole, ring = left.indices.filter { left[$0] }
    while !ring.isEmpty {
        var done: [Int] = [], rest: [Int] = []
        for i in ring {
            let x = i % w, y = i / w
            var sum = [0.0, 0.0, 0.0], n = 0
            for dy in -1...1 { for dx in -1...1 { let u = x + dx, v = y + dy, j = v * w + u; if u >= 0 && v >= 0 && u < w && v < h && !left[j] { n += 1; for c in 0..<3 { sum[c] += Double(l.rgb[j * 3 + c]) } } } }
            if n > 0 { done.append(i); for c in 0..<3 { l.rgb[i * 3 + c] = Float(sum[c] / Double(n)) } } else { rest.append(i) }
        }
        if done.isEmpty { return }
        for i in done { left[i] = false }
        ring = rest
    }
}

private struct Answer { var near: [Int32], w: Int, h: Int }
private func solve(_ level: inout Layer, _ from: Answer?, _ random: inout Random, _ rounds: Int) -> Answer? {
    let w = level.w, h = level.h, n = w * h, hole = level.hole, touched = grown(hole, w, h, R)
    var good = [Bool](repeating: false, count: n), sources: [Int] = [], todo: [Int] = []
    if h > 2 * R && w > 2 * R { for y in R..<h - R { for x in R..<w - R { let i = y * w + x; if touched[i] { todo.append(i) } else { good[i] = true; sources.append(i) } } } }
    if sources.count < 20 || todo.isEmpty { return nil }
    var near = [Int32](repeating: -1, count: n), costs = [Float](repeating: 0, count: n)
    let trust = hole.map { Float($0 ? 0.35 : 1) } // real pixels count for more than guessed ones
    for i in todo {
        var start = -1
        if let from {
            // The coarser answer, twice as large, gives the starting point.
            let x = i % w, y = i / w, k = Int(from.near[min(from.h - 1, y >> 1) * from.w + min(from.w - 1, x >> 1)])
            if k >= 0 { start = min(h - R - 1, (k / from.w) * 2 + (y & 1)) * w + min(w - R - 1, k % from.w * 2 + (x & 1)); if !good[start] { start = -1 } }
        }
        near[i] = Int32(start >= 0 ? start : sources[min(sources.count - 1, Int(random.next() * Double(sources.count)))])
    }
    func vote(_ rgb: inout [Float]) {
        var sum = [Float](repeating: 0, count: n * 3), weight = [Float](repeating: 0, count: n)
        for i in todo {
            let k = Int(near[i]), strong = 1 / (1 + Double(costs[i]) * 0.02)
            for dy in -R...R { for dx in -R...R {
                let p = i + dy * w + dx
                if !hole[p] { continue }
                let q = (k + dy * w + dx) * 3, s = strong / Double(1 + dx * dx + dy * dy)
                weight[p] = Float(Double(weight[p]) + s)
                for c in 0..<3 { sum[p * 3 + c] = Float(Double(sum[p * 3 + c]) + Double(rgb[q + c]) * s) }
            } }
        }
        for p in 0..<n where weight[p] != 0 { for c in 0..<3 { rgb[p * 3 + c] = Float(Double(sum[p * 3 + c]) / Double(weight[p])) } }
    }
    if from != nil { vote(&level.rgb) }
    for _ in 0..<rounds {
        level.rgb.withUnsafeBufferPointer { rgb in trust.withUnsafeBufferPointer { trust in good.withUnsafeBufferPointer { good in
            func cost(_ a: Int, _ b: Int, _ most: Double) -> Double {
                var sum = 0.0
                for dy in -R...R {
                    var p = a + dy * w - R, q = (b + dy * w - R) * 3
                    for _ in 0..<(2 * R + 1) {
                        let r = Double(rgb[p * 3]) - Double(rgb[q]), g = Double(rgb[p * 3 + 1]) - Double(rgb[q + 1]), u = Double(rgb[p * 3 + 2]) - Double(rgb[q + 2])
                        sum += (r * r + g * g + u * u) * Double(trust[p])
                        p += 1; q += 3
                    }
                    if sum >= most { return .infinity }
                }
                return sum
            }
            for i in todo { costs[i] = Float(cost(i, Int(near[i]), .infinity)) }
            for pass in 0..<2 {
                let step = pass == 1 ? -1 : 1
                for k in 0..<todo.count {
                    let i = todo[pass == 1 ? todo.count - 1 - k : k]
                    func attempt(_ j: Int) {
                        if j < 0 || j >= n || !good[j] || j == Int(near[i]) { return }
                        let c = cost(i, j, Double(costs[i]))
                        if c < Double(costs[i]) { costs[i] = Float(c); near[i] = Int32(j) }
                    }
                    if near[i - step] >= 0 { attempt(Int(near[i - step]) + step) }
                    if near[i - step * w] >= 0 { attempt(Int(near[i - step * w]) + step * w) }
                    var r = Double(max(w, h)) / 2
                    while r >= 1 {
                        let x = Int(near[i]) % w + round(half: (random.next() * 2 - 1) * r), y = Int(near[i]) / w + round(half: (random.next() * 2 - 1) * r)
                        if x >= R && y >= R && x < w - R && y < h - R { attempt(y * w + x) }
                        r /= 2.5
                    }
                }
            }
        } } }
        vote(&level.rgb)
    }
    return Answer(near: near, w: w, h: h)
}

/// Changes rgba where `hole` is set. Returns false when too little of the picture is left to borrow from.
public func fillHole(_ rgba: inout [UInt8], _ hole: [Bool], _ w: Int, _ h: Int, seed: Int = 7) -> Bool {
    var random = Random(seed), rgb = [Float](repeating: 0, count: w * h * 3)
    for i in 0..<w * h { for c in 0..<3 { rgb[i * 3 + c] = Float(rgba[i * 4 + c]) } }
    var levels = [Layer(rgb: rgb, hole: hole, w: w, h: h)]
    while min(levels.last!.w, levels.last!.h) > 44 { levels.append(half(levels.last!)) }
    // Work is done at up to this size. Larger levels only copy the detail that the answer points to.
    let fine = levels.firstIndex { max($0.w, $0.h) <= 760 } ?? -1
    var answer: Answer?
    for k in levels.indices.reversed() {
        if answer == nil { creep(&levels[k]) }
        let next = solve(&levels[k], answer, &random, k < fine ? 0 : k == levels.count - 1 ? 14 : k == fine ? 3 : 6)
        if next == nil && answer != nil { return false }
        answer = next
    }
    if answer == nil { return false }
    let done = levels[0].rgb
    for i in 0..<w * h where hole[i] { for c in 0..<3 { rgba[i * 4 + c] = UInt8(max(0, min(255, done[i * 3 + c])).rounded(.toNearestOrEven)) } }
    return true
}
