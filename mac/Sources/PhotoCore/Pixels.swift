// Pixel work for refining edges, healing spots and lighting a scene. Pictures are RGBA, one byte each.
import Foundation

private func make(_ n: Int, _ f: (Int) -> Float) -> [Float] { [Float](unsafeUninitializedCapacity: n) { b, c in for i in 0..<n { b[i] = f(i) }; c = n } }

/// The random numbers of the first version of PhotoMini, rounding included, so both heal a spot the same way.
struct Random {
    var seed: Double
    init(_ seed: Int) { self.seed = Double(seed) }
    mutating func next() -> Double {
        let v = (seed * 1103515245 + 12345).truncatingRemainder(dividingBy: 4294967296)
        seed = Double(UInt32(v) & 0x7fffffff)
        return seed / 0x7fffffff
    }
}

/// Average colour of the pixels in `on`, near every pixel. Close neighbours win; wider circles fill what they miss.
private func nearby(_ rgb: [[Float]], _ on: [Float], _ w: Int, _ h: Int) -> (colour: [[Float]], done: [Int]) {
    let n = w * h
    var out = rgb.map { _ in [Float](repeating: 0, count: n) }, done = [Int](repeating: 0, count: n)
    for r in [3, 9, 27, 81, 243] {
        let weight = boxBlur(on, w, h, r), sums = rgb.map { c in boxBlur(make(n) { c[$0] * on[$0] }, w, h, r) }
        for i in 0..<n where done[i] == 0 && weight[i] > 0.015 { done[i] = r; for c in 0..<3 { out[c][i] = sums[c][i] / weight[i] } }
    }
    return (out, done)
}

/// Works out how solid each brushed pixel is, by comparing it with the subject and the background beside it.
/// This finds single hairs and fuzzy fabric, which a mask made of outlines cannot.
public func matte(_ rgba: [UInt8], _ alpha: [Float], _ brushed: [Float], _ w: Int, _ h: Int) -> [Float] {
    let n = w * h, rgb = (0..<3).map { c in make(n) { Float(rgba[$0 * 4 + c]) / 255 } }
    let front = nearby(rgb, make(n) { alpha[$0] > 0.95 && brushed[$0] < 0.05 ? 1 : 0 }, w, h), back = nearby(rgb, make(n) { alpha[$0] < 0.05 && brushed[$0] < 0.05 ? 1 : 0 }, w, h)
    let grey = make(n) { rgb[0][$0] * 0.3 + rgb[1][$0] * 0.59 + rgb[2][$0] * 0.11 }
    let guess = snapToEdges(alpha, grey, w, h, max(2, round(half: Double(max(w, h)) / 256)))
    return make(n) { i in
        let old = alpha[i]
        if brushed[i] < 0.02 { return old }
        if front.done[i] == 0 || back.done[i] == 0 { return guess[i] }
        // Deep inside the subject, a marking that happens to match the background is not a hole. The same goes for far outside.
        if (old > 0.95 && back.done[i] > front.done[i]) || (old < 0.05 && front.done[i] > back.done[i] * 9) { return old }
        var along: Float = 0, apart: Float = 0
        for c in 0..<3 { let d = front.colour[c][i] - back.colour[c][i]; along += (rgb[c][i] - back.colour[c][i]) * d; apart += d * d }
        // When both sides have the same colour the comparison means nothing, so the edge guess takes over.
        let trust = apart / (apart + 0.012), found = clamp((along / (apart == 0 ? 1 : apart) - 0.08) / 0.84)
        return clamp(found * trust + guess[i] * (1 - trust))
    }
}

/// Fills `hole` with the best matching piece from nearby, then shifts its colours to meet the edges. Changes rgba.
public func heal(_ rgba: inout [UInt8], _ hole: [Bool], _ w: Int, _ h: Int, seed: Int = 7) -> Bool {
    var inside: [Int] = [], ring: [Int] = [], x0 = w, y0 = h, x1 = -1, y1 = -1
    for i in 0..<hole.count where hole[i] { let x = i % w, y = i / w; inside.append(i); x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y) }
    if inside.isEmpty { return false }
    let size = max(x1 - x0, y1 - y0) + 1, wide = max(3, round(half: Double(size) * 0.2)), near = boxBlur(hole.map { $0 ? 1 : 0 }, w, h, wide)
    for i in 0..<hole.count where !hole[i] && near[i] > 0 { ring.append(i) }
    if ring.isEmpty { return false }
    var random = Random(seed)
    let some = ring.count > 500 ? (0..<500).map { _ in ring[min(ring.count - 1, Int(random.next() * Double(ring.count)))] } : ring
    let left = max(0, x0 - wide), top = max(0, y0 - wide), right = min(w - 1, x1 + wide), bottom = min(h - 1, y1 + wide)
    var best = Double.infinity, at: (Int, Int)?
    func attempt(_ dx: Int, _ dy: Int) {
        if left + dx < 0 || top + dy < 0 || right + dx >= w || bottom + dy >= h { return }
        if abs(dx) <= x1 - x0 && abs(dy) <= y1 - y0 { return }
        let shift = dy * w + dx
        var sum = 0
        for i in some {
            if hole[i + shift] { return }
            let a = i * 4, b = (i + shift) * 4, r = Int(rgba[a]) - Int(rgba[b]), g = Int(rgba[a + 1]) - Int(rgba[b + 1]), u = Int(rgba[a + 2]) - Int(rgba[b + 2])
            sum += r * r + g * g + u * u
            if Double(sum) > best { return }
        }
        let c = Double(sum) * (1 + 0.15 * hypot(Double(dx), Double(dy)) / Double(max(w, h)))
        if c < best { best = c; at = (dx, dy) }
    }
    for _ in 0..<900 { let dx = round(half: (random.next() * 2 - 1) * Double(w)), dy = round(half: (random.next() * 2 - 1) * Double(h)); attempt(dx, dy) }
    if at == nil { return false }
    var step = max(1, size >> 2)
    while step >= 1 {
        for _ in 0..<24 { let now = at!, dx = now.0 + round(half: (random.next() * 2 - 1) * Double(step)), dy = now.1 + round(half: (random.next() * 2 - 1) * Double(step)); attempt(dx, dy) }
        step >>= 1
    }
    let shift = at!.1 * w + at!.0
    // The gap in colour around the edge, spread smoothly across the hole.
    var known = [Float](repeating: 0, count: w * h), gap = [[Float]](repeating: known, count: 3)
    for i in ring { known[i] = 1; for c in 0..<3 { gap[c][i] = Float(rgba[i * 4 + c]) - Float(rgba[(i + shift) * 4 + c]) } }
    let spread = max(2, round(half: Double(size) * 0.6)), weight = boxBlur(boxBlur(known, w, h, spread), w, h, spread)
    for c in 0..<3 {
        let smooth = boxBlur(boxBlur(gap[c], w, h, spread), w, h, spread)
        for i in inside { gap[c][i] = smooth[i] / (weight[i] == 0 ? 1 : weight[i]) }
        for _ in 0..<40 { for i in inside where i >= w && i < w * (h - 1) && i % w != 0 && i % w < w - 1 { gap[c][i] = (gap[c][i - 1] + gap[c][i + 1] + gap[c][i - w] + gap[c][i + w]) / 4 } }
    }
    let copy = inside.map { i in (0..<3).map { Float(rgba[(i + shift) * 4 + $0]) + gap[$0][i] } }
    for (k, i) in inside.enumerated() { for c in 0..<3 { rgba[i * 4 + c] = UInt8(max(0, min(255, copy[k][c])).rounded(.toNearestOrEven)) } }
    return true
}

/// Heals a whole stroke in short pieces, so a wire borrows from beside itself all the way along. Returns what was filled.
public func healStroke(_ rgba: inout [UInt8], _ w: Int, _ h: Int, _ pts: [Point], _ r: Double) -> [Bool]? {
    var walk = [pts[0]]
    for k in 1..<max(1, pts.count) {
        let a = pts[k - 1], b = pts[k], n = Int((hypot(b.x - a.x, b.y - a.y) / max(1, r / 2)).rounded(.up))
        if n > 0 { for i in 1...n { let t = Double(i); walk.append(Point(a.x + (b.x - a.x) * t / Double(n), a.y + (b.y - a.y) * t / Double(n))) } }
    }
    func disc(_ into: inout [Bool], _ p: Point) {
        let top = max(0, Int((p.y - r).rounded(.up))), low = min(h - 1, Int((p.y + r).rounded(.down))), left = max(0, Int((p.x - r).rounded(.up))), right = min(w - 1, Int((p.x + r).rounded(.down)))
        if top > low || left > right { return }
        for y in top...low { for x in left...right where (Double(x) - p.x) * (Double(x) - p.x) + (Double(y) - p.y) * (Double(y) - p.y) <= r * r { into[y * w + x] = true } }
    }
    var waiting = [Bool](repeating: false, count: w * h)
    for p in walk { disc(&waiting, p) }
    let all = waiting
    var healed = false
    for k in stride(from: 0, to: walk.count, by: 8) {
        let some = walk[k..<min(walk.count, k + 9)]
        var piece = [Bool](repeating: false, count: w * h)
        for p in some { disc(&piece, p) }
        for i in 0..<piece.count where !waiting[i] { piece[i] = false }
        // A wide window keeps the search local and quick, whatever the size of the photo.
        let reach = Double(round(half: r * 9)), xs = some.map(\.x), ys = some.map(\.y)
        let x0 = max(0, Int((xs.min()! - reach).rounded(.down))), y0 = max(0, Int((ys.min()! - reach).rounded(.down))), x1 = min(w, Int((xs.max()! + reach).rounded(.up))), y1 = min(h, Int((ys.max()! + reach).rounded(.up))), pw = x1 - x0, ph = y1 - y0
        if pw < 1 || ph < 1 { continue }
        var part: [UInt8] = [], gone: [Bool] = []
        part.reserveCapacity(pw * ph * 4); gone.reserveCapacity(pw * ph)
        for y in y0..<y1 { part += rgba[(y * w + x0) * 4..<(y * w + x1) * 4]; gone += piece[y * w + x0..<y * w + x1] }
        if !heal(&part, gone, pw, ph, seed: k + 7) { continue }
        healed = true
        for y in 0..<ph { for x in 0..<pw where gone[y * pw + x] { let to = (y + y0) * w + x + x0; waiting[to] = false; for c in 0..<3 { rgba[to * 4 + c] = part[(y * pw + x) * 4 + c] } } }
    }
    return healed ? all : nil
}

public struct Lamp: Sendable { public var x, y, z, r: Double; public init(x: Double, y: Double, z: Double, r: Double) { self.x = x; self.y = y; self.z = z; self.r = r } }
/// How strongly a lamp lights every part of a scene. `map` holds nearness (0 far, 1 near) with sides of `size`, and `values`
/// is the same at the size of the photo with exact edges. The lamp has a place, a reach and its own nearness `z`.
public func lampLight(map: [Float], size: Int, values: [UInt8], vw: Int, vh: Int, _ lamp: Lamp, _ w: Int, _ h: Int) -> [Float] {
    let long = Double(max(w, h)), deep = 0.6, reach = max(0.02, lamp.r), soft = boxBlur(boxBlur(map, size, size, 7), size, size, 7), lz = lamp.z * deep + reach * 0.35, W = Double(w), H = Double(h), S = Double(size)
    func at(_ x: Int, _ y: Int) -> Double { Double(soft[min(size - 1, max(0, y)) * size + min(size - 1, max(0, x))]) }
    var out = [Float](repeating: 0, count: w * h)
    out.withUnsafeMutableBufferPointer { b in
        let to = Shared(b)
        DispatchQueue.concurrentPerform(iterations: h) { y in
            for x in 0..<w {
                let fx = (Double(x) + 0.5) / W, fy = (Double(y) + 0.5) / H, near = Double(values[Int(fy * Double(vh)) * vw + Int(fx * Double(vw))]) / 255, mx = Int(fx * S), my = Int(fy * S)
                // Which way the surface faces, from how fast nearness changes around it.
                let nx = -(at(mx + 3, my) - at(mx - 3, my)) * deep * S / 6 * (long / W), ny = -(at(mx, my + 3) - at(mx, my - 3)) * deep * S / 6 * (long / H), nl = (nx * nx + ny * ny + 1).squareRoot()
                let dx = (lamp.x * W - Double(x)) / long, dy = (lamp.y * H - Double(y)) / long, dz = lz - near * deep, d = max(1e-6, (dx * dx + dy * dy + dz * dz).squareRoot()), t = clamp(1 - d / (reach * 2.2))
                to.p[y * w + x] = Float(clamp(t * t * (3 - 2 * t) * 1.35 * (0.3 + 0.7 * max(0, (dx * nx + dy * ny + dz) / nl / d))))
            }
        }
    }
    return out
}

/// How much haze lies over each part of a photo, from 0 to 1, and the colour of that haze.
public struct Haze: Sendable { public let map: [Float], w: Int, h: Int, air: [Double] }
/// A clear outdoor spot always has something dark or colourful nearby, so the darkest channel around a spot shows the haze (He et al.).
public func hazeOf(_ rgba: [UInt8], _ w: Int, _ h: Int) -> Haze {
    let n = w * h, long = max(w, h), r = max(1, round(half: Double(long) / 80))
    var low = [Float](repeating: 0, count: n), grey = low
    for i in 0..<n { let r = Float(rgba[i * 4]), g = Float(rgba[i * 4 + 1]), b = Float(rgba[i * 4 + 2]); low[i] = min(r, g, b) / 255; grey[i] = (r * 0.3 + g * 0.59 + b * 0.11) / 255 }
    func least(_ from: [Float], _ count: Int, _ lines: Int, _ step: Int, _ jump: Int) -> [Float] {
        var to = from
        from.withUnsafeBufferPointer { f in to.withUnsafeMutableBufferPointer { t in
            for l in 0..<lines { for i in 0..<count {
                var v: Float = 1
                for j in max(0, i - r)...min(count - 1, i + r) { v = min(v, f[l * jump + j * step]) }
                t[l * jump + i * step] = v
            } }
        } }
        return to
    }
    let dark = least(least(low, w, h, 1, w), h, w, w, 1), limit = dark.sorted()[Int(Double(n) * 0.999)]
    // The haze has the colour of the most hazy thousandth of the photo.
    var air = [0.0, 0, 0], count = 0.0
    for i in 0..<n where dark[i] >= limit { count += 1; for k in 0..<3 { air[k] += Double(rgba[i * 4 + k]) / 255 } }
    air = air.map { max(0.5, $0 / count) }
    let most = Float(air.max()!)
    return Haze(map: snapToEdges(dark.map { min(1, $0 / most) }, grey, w, h, max(2, round(half: Double(long) / 20)), stretch: 1), w: w, h: h, air: air)
}

/// How often each level of red, green, blue and light occurs, in 64 steps, and the share of pixels that lost all detail.
public struct LevelCount: Equatable, Sendable { public var bins = [[Int]](repeating: [Int](repeating: 0, count: 64), count: 4), dark = 0.0, bright = 0.0 }
public func countLevels(_ rgba: [UInt8]) -> LevelCount {
    var l = LevelCount(), all = 0.0
    for i in stride(from: 0, to: rgba.count, by: 4) where rgba[i + 3] >= 128 {
        let r = Int(rgba[i]), g = Int(rgba[i + 1]), b = Int(rgba[i + 2])
        all += 1; l.bins[0][r >> 2] += 1; l.bins[1][g >> 2] += 1; l.bins[2][b >> 2] += 1
        let light = 0.2126 * Double(r) + 0.7152 * Double(g) + 0.0722 * Double(b)
        l.bins[3][Int(light) >> 2] += 1
        if max(r, g, b) <= 2 { l.dark += 1 }
        if min(r, g, b) >= 253 { l.bright += 1 }
    }
    if all > 0 { l.dark /= all; l.bright /= all }
    return l
}
