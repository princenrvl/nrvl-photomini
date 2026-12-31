// Pure mask maths. No screen and no graphics chip, so all of it runs in tests.
import Foundation

public struct Point: Equatable, Codable, Sendable {
    public var x, y: Double
    public init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
}
/// A rectangle. Depending on the place, in pixels or in fractions of the picture.
public struct Area: Equatable, Codable, Sendable {
    public var x, y, w, h: Double
    public init(_ x: Double, _ y: Double, _ w: Double, _ h: Double) { self.x = x; self.y = y; self.w = w; self.h = h }
    public static let whole = Area(0, 0, 1, 1)
    public var right: Double { x + w }
    public var bottom: Double { y + h }
    public func contains(_ p: Point) -> Bool { p.x >= x && p.y >= y && p.x < x + w && p.y < y + h }
}

/// Rounds halves up, like the first version of PhotoMini, so both give the same pixels.
@inlinable public func round(half v: Double) -> Int { Int((v + 0.5).rounded(.down)) }
@inlinable public func clamp(_ v: Float) -> Float { v < 0 ? 0 : v > 1 ? 1 : v }
@inlinable public func clamp(_ v: Double, _ low: Double = 0, _ high: Double = 1) -> Double { min(high, max(low, v)) }

/// Labels 4-connected regions of `on`. Returns the label map and one area per label.
func regions(_ on: [Bool], _ w: Int, _ h: Int) -> (label: [Int32], areas: [Int]) {
    var label = [Int32](repeating: 0, count: w * h), areas = [0], stack: [Int] = []
    for i in 0..<on.count where on[i] && label[i] == 0 {
        let id = Int32(areas.count)
        var area = 0
        stack.append(i)
        label[i] = id
        while let p = stack.popLast() {
            let x = p % w
            area += 1
            func visit(_ q: Int) { if on[q] && label[q] == 0 { label[q] = id; stack.append(q) } }
            if x > 0 { visit(p - 1) }
            if x < w - 1 { visit(p + 1) }
            if p >= w { visit(p - w) }
            if p + w < on.count { visit(p + w) }
        }
        areas.append(area)
    }
    return (label, areas)
}

/// Removes the model's speckle: smooths, drops stray islands, fills pinholes. `seed` is the hovered pixel, if any.
public func cleanLogits(_ raw: [Float], _ size: Int, seed: Int = -1) -> [Float] {
    var out = boxBlur(raw, size, size, 1)
    let fg = regions(out.map { $0 > 0 }, size, size), biggest = Double(fg.areas.max()!)
    let home = seed >= 0 && seed < out.count ? Int(fg.label[seed]) : -1
    let keep = fg.areas.enumerated().map { $0 > 0 && (Double($1) >= biggest * 0.05 || $0 == home) }
    for i in 0..<out.count where out[i] > 0 && !keep[Int(fg.label[i])] { out[i] = -4 }
    let bg = regions(out.map { $0 <= 0 }, size, size)
    for i in 0..<out.count where out[i] <= 0 && Double(bg.areas[Int(bg.label[i])]) < biggest * 0.004 { out[i] = 4 }
    return out
}

public struct Bounds: Equatable, Sendable {
    public var x, y, w, h, area: Double
    public init(x: Double, y: Double, w: Double, h: Double, area: Double) { self.x = x; self.y = y; self.w = w; self.h = h; self.area = area }
}
/// Bounding box as fractions, or nil when the mask is empty.
public func bounds(_ logits: [Float], _ size: Int) -> Bounds? {
    var x0 = size, y0 = size, x1 = -1, y1 = -1, area = 0
    for i in 0..<logits.count where logits[i] > 0 {
        let x = i % size, y = i / size
        area += 1
        x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
    }
    guard area > 0 else { return nil }
    let n = Double(size)
    return Bounds(x: Double(x0) / n, y: Double(y0) / n, w: Double(x1 - x0 + 1) / n, h: Double(y1 - y0 + 1) / n, area: Double(area) / Double(logits.count))
}

/// Samples a fractional region of the logits at w x h, interpolating before the threshold so edges stay smooth.
public func resample(_ logits: [Float], _ size: Int, _ w: Int, _ h: Int, _ region: Area = .whole) -> [Float] {
    let n = Double(size), top = Double(size - 1)
    func spot(_ from: Double, _ length: Double, _ k: Int, _ count: Int) -> (Int, Int, Float) {
        let f = min(top, max(0, (from + (Double(k) + 0.5) / Double(count) * length) * n - 0.5)), i = Int(f)
        return (i, min(size - 1, i + 1), Float(f - Double(i)))
    }
    let xs = (0..<w).map { spot(region.x, region.w, $0, w) }
    return logits.withUnsafeBufferPointer { l in
        [Float](unsafeUninitializedCapacity: w * h) { out, count in
            for y in 0..<h {
                let (y0, y1, ty) = spot(region.y, region.h, y, h)
                for x in 0..<w {
                    let (x0, x1, tx) = xs[x], a = l[y0 * size + x0], b = l[y0 * size + x1], c = l[y1 * size + x0], d = l[y1 * size + x1]
                    out[y * w + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty
                }
            }
            count = w * h
        }
    }
}

public func toAlpha(_ logits: [Float], gain: Float = 0.5) -> [Float] { logits.map { clamp(0.5 + $0 * gain) } }

public func iou(_ a: [Float], _ b: [Float]) -> Double {
    var both = 0, any = 0
    for i in 0..<a.count { let p = a[i] > 0, q = b[i] > 0; if p && q { both += 1 }; if p || q { any += 1 } }
    return any > 0 ? Double(both) / Double(any) : 0
}

/// Mean over a (2r+1) square, clipped at the borders. Cost does not depend on r.
public func boxBlur(_ src: [Float], _ w: Int, _ h: Int, _ r: Int) -> [Float] {
    func pass(_ from: [Float], _ n: Int, _ lines: Int, _ step: Int, _ jump: Int) -> [Float] {
        let out = UnsafeMutableBufferPointer<Float>.allocate(capacity: from.count)
        defer { out.deallocate() }
        let to = Shared(out)
        from.withUnsafeBufferPointer { source in
            let f = Shared(UnsafeMutableBufferPointer(mutating: source))
            // Rows do not depend on each other, so every core takes some.
            let chunk = max(1, lines / 64)
            DispatchQueue.concurrentPerform(iterations: (lines + chunk - 1) / chunk) { part in
                for l in part * chunk..<min(lines, (part + 1) * chunk) {
                    let at = l * jump
                    var sum = 0.0, count = 0
                    for i in 0..<min(r, n) { sum += Double(f.p[at + i * step]); count += 1 }
                    for i in 0..<n {
                        if i + r < n { sum += Double(f.p[at + (i + r) * step]); count += 1 }
                        if i - r > 0 { sum -= Double(f.p[at + (i - r - 1) * step]); count -= 1 }
                        to.p[at + i * step] = Float(sum / Double(count))
                    }
                }
            }
        }
        return Array(out)
    }
    return pass(pass(src, w, h, 1, w), h, w, w, 1)
}
/// Lets several cores write to separate parts of one buffer.
struct Shared<T>: @unchecked Sendable { let p: UnsafeMutableBufferPointer<T>; init(_ p: UnsafeMutableBufferPointer<T>) { self.p = p } }

/// Guided filter (He et al.): pulls a soft mask onto the edges of the grey photo.
public func snapToEdges(_ alpha: [Float], _ grey: [Float], _ w: Int, _ h: Int, _ r: Int, eps: Float = 1e-3, stretch: Float = 1.6) -> [Float] {
    let n = w * h
    func make(_ f: (Int) -> Float) -> [Float] { [Float](unsafeUninitializedCapacity: n) { b, c in for i in 0..<n { b[i] = f(i) }; c = n } }
    let mg = boxBlur(grey, w, h, r), ma = boxBlur(alpha, w, h, r), cov = boxBlur(make { grey[$0] * alpha[$0] }, w, h, r), vari = boxBlur(make { grey[$0] * grey[$0] }, w, h, r)
    let a = make { (cov[$0] - mg[$0] * ma[$0]) / (vari[$0] - mg[$0] * mg[$0] + eps) }
    let b = make { ma[$0] - a[$0] * mg[$0] }
    let A = boxBlur(a, w, h, r), B = boxBlur(b, w, h, r)
    // The stretch restores solid insides and clean outsides that the averaging greyed out.
    return make { clamp((A[$0] * grey[$0] + B[$0] - 0.5) * stretch + 0.5) }
}

/// Selects pixels near the colour at (x, y): the touching patch, or every match in the picture.
public func pickColour(_ rgba: [UInt8], _ w: Int, _ h: Int, _ x: Int, _ y: Int, _ tolerance: Double, _ everywhere: Bool) -> [Bool] {
    let at = (y * w + x) * 4, r = Int(rgba[at]), g = Int(rgba[at + 1]), b = Int(rgba[at + 2]), limit = tolerance * tolerance * 3
    return rgba.withUnsafeBufferPointer { p in
        func near(_ i: Int) -> Bool { let dr = Int(p[i * 4]) - r, dg = Int(p[i * 4 + 1]) - g, db = Int(p[i * 4 + 2]) - b; return Double(dr * dr + dg * dg + db * db) <= limit }
        var out = [Bool](repeating: false, count: w * h)
        if everywhere { for i in 0..<out.count { out[i] = near(i) }; return out }
        var stack = [y * w + x]
        while var i = stack.popLast() {
            let row = i - i % w
            while i > row && !out[i - 1] && near(i - 1) { i -= 1 }
            var up = false, down = false
            while i < row + w && !out[i] && near(i) {
                out[i] = true
                let u = i - w, d = i + w, goUp = u >= 0 && !out[u] && near(u), goDown = d < out.count && !out[d] && near(d)
                if goUp && !up { stack.append(u) }
                if goDown && !down { stack.append(d) }
                up = goUp; down = goDown
                i += 1
            }
        }
        return out
    }
}

/// Largest centred crop with the given width/height ratio.
public func centredCrop(_ w: Double, _ h: Double, _ ratio: Double) -> Area {
    let cw = min(w, Double(round(half: h * ratio))), ch = min(h, Double(round(half: w / ratio)))
    return Area(Double(round(half: (w - cw) / 2)), Double(round(half: (h - ch) / 2)), cw, ch)
}

/// Moves crop edges named in `grip` ("n", "se", "move"...) by dx, dy, inside w x h, holding `ratio` when set.
public func dragCrop(_ crop: Area, _ grip: String, _ dx: Double, _ dy: Double, _ w: Double, _ h: Double, _ ratio: Double?) -> Area {
    func whole(_ v: Double) -> Double { Double(round(half: v)) }
    if grip == "move" { return Area(whole(min(w - crop.w, max(0, crop.x + dx))), whole(min(h - crop.h, max(0, crop.y + dy))), crop.w, crop.h) }
    let least = min(16, w, h), west = grip.contains("w"), north = grip.contains("n"), across = west || grip.contains("e"), updown = north || grip.contains("s")
    let maxW = west ? crop.x + crop.w : w - crop.x, maxH = north ? crop.y + crop.h : h - crop.y
    var cw = min(maxW, max(least, crop.w + (across ? (west ? -dx : dx) : 0))), ch = min(maxH, max(least, crop.h + (updown ? (north ? -dy : dy) : 0)))
    if let ratio {
        if !across { cw = ch * ratio }
        cw = min(cw, maxW, maxH * ratio)
        ch = cw / ratio
    }
    cw = max(1, whole(cw)); ch = max(1, whole(ch))
    return Area(whole(west ? crop.x + crop.w - cw : crop.x), whole(north ? crop.y + crop.h - ch : crop.y), cw, ch)
}

/// Final pixel size: the crop scaled so its longest side equals `longest`, or left alone when that is nil.
public func outputSize(_ crop: Area, _ longest: Int?) -> (w: Int, h: Int) {
    let k = longest.map { Double($0) / max(crop.w, crop.h) } ?? 1
    return (max(1, round(half: crop.w * k)), max(1, round(half: crop.h * k)))
}

/// Tells a backdrop from a subject. A backdrop is mostly sky, farther away than the rest, or runs from side to side.
/// `near` (0 far, 1 near) and `sky` are square maps with sides of `size`.
public func isBackdrop(_ logits: [Float], _ n: Int, near: [Float], sky: [Float], _ size: Int) -> Bool {
    var all = 0.0, inside = 0.0, outside = 0.0, above = 0.0, left = 0, right = 0
    for y in 0..<n {
        if logits[y * n + 1] > 0 { left += 1 }
        if logits[y * n + n - 2] > 0 { right += 1 }
        for x in 0..<n {
            let i = y * size / n * size + x * size / n
            if logits[y * n + x] > 0 { all += 1; inside += Double(near[i]); above += Double(sky[i]) } else { outside += Double(near[i]) }
        }
    }
    return above / all > 0.5 || inside / all < outside / (Double(n * n) - all) || min(left, right) * 2 > n
}

/// True for ground, bushes and other surroundings that are near but are no subject: they run along the borders of the
/// picture, or reach from near to far. `depthAt` gives the nearness of a pixel of the mask.
public func isGround(_ logits: [Float], _ size: Int, _ depthAt: (Int) -> Float) -> Bool {
    func side(_ at: (Int) -> Int) -> Double { Double((0..<size).reduce(0) { $0 + (logits[at($1)] > 0 ? 1 : 0) }) / Double(size) }
    let last = size - 1, bottom = side { last * size + $0 }, edge = bottom + side { $0 } + side { $0 * size } + side { $0 * size + last }, b = bounds(logits, size)
    var n = 0.0, sum = 0.0, squares = 0.0
    for i in 0..<logits.count where logits[i] > 0 { let d = Double(depthAt(i)); n += 1; sum += d; squares += d * d }
    let uneven = n > 0 ? max(0, squares / n - (sum / n) * (sum / n)).squareRoot() : 0, fill = b.map { $0.area / $0.w / $0.h } ?? 0
    return bottom > 0.9 || edge > 1.2 || (edge > 0.8 && fill < 0.5) || (edge > 0.3 && uneven > 0.18)
}

/// Places that are nearer than what is around them, the clearest first, as fractions of the picture. Whatever `known`
/// holds is left out, so that a large thing does not hide a small one next to it.
public func standouts(_ near: [Float], _ size: Int, known: [Bool]? = nil, most: Int = 14, cells: Int = 64) -> [Point] {
    let known = known ?? [Bool](repeating: false, count: size * size), r = round(half: Double(size) / 10)
    let share = boxBlur(known.map { $0 ? 0 : 1 }, size, size, r), blurred = boxBlur(near.enumerated().map { known[$0] ? 0 : $1 }, size, size, r)
    var spots: [(p: Point, by: Double)] = []
    for y in 0..<cells { for x in 0..<cells {
        let fx = (Double(x) + 0.5) / Double(cells), fy = (Double(y) + 0.5) / Double(cells), i = Int(fy * Double(size)) * size + Int(fx * Double(size)), by = Double(near[i]) - Double(blurred[i]) / Double(share[i])
        if !known[i] && by > 0.05 { spots.append((Point(fx, fy), by)) }
    } }
    var kept: [Point] = []
    for s in spots.enumerated().sorted(by: { ($1.element.by, $0.offset) < ($0.element.by, $1.offset) }).map(\.element.p) where kept.count < most && kept.allSatisfy({ hypot($0.x - s.x, $0.y - s.y) > 0.05 }) { kept.append(s) }
    return kept
}
