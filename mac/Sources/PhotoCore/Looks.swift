// Colour maths. Every adjustment and filter is baked into one 3D table, so any mix of them costs the same to draw.
import Foundation

public typealias RGB = SIMD3<Double>
@inline(__always) private func clamped(_ c: RGB) -> RGB { c.clamped(lowerBound: RGB(repeating: 0), upperBound: RGB(repeating: 1)) }
@inline(__always) private func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
private func ramp(_ a: Double, _ b: Double, _ v: Double) -> Double { let t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
@inline(__always) private func luma(_ c: RGB) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }
private func bend(_ v: Double) -> Double { v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v) }
public func rgb(of hex: String) -> RGB {
    let v = Int(hex.dropFirst(), radix: 16) ?? 0
    return RGB(Double(v >> 16 & 255), Double(v >> 8 & 255), Double(v & 255)) / 255
}

/// A filter: a formula, or a table with `size` steps for each of red, green and blue.
public final class Look: Identifiable, @unchecked Sendable {
    public let key: String?, name: String, group: String, size: Int
    let colour: ((RGB) -> RGB)?
    private let make: () -> [Float]
    public private(set) lazy var table: [Float] = make() // four numbers for each colour, red changing fastest
    public init(key: String? = nil, name: String, group: String, size: Int = 0, colour: ((RGB) -> RGB)? = nil, table: @escaping @autoclosure () -> [Float] = []) {
        self.key = key; self.name = name; self.group = group; self.size = size; self.colour = colour; make = table
    }
}

public struct Tone: Equatable, @unchecked Sendable {
    public var exposure = 0.0, dehaze = 0.0, texture = 0.0, grain = 0.0
    public var brightness = 0.0, contrast = 0.0, highlights = 0.0, shadows = 0.0, warmth = 0.0, tint = 0.0, saturation = 0.0, vibrance = 0.0, hue = 0.0, sharpness = 0.0, blur = 0.0, bokeh = 0.0
    public var curves: [String: [Point]] = [:], mixer: [String: [Double]] = [:]
    public var wash = 0.0, washColour = "#c2203a", look: Look?, lookAmount = 100.0
    public var solid = 0.0, solidColour = "#f4f4f2"
    public init() {}
    public static func == (a: Tone, b: Tone) -> Bool {
        a.numbers == b.numbers && a.curves == b.curves && a.mixer == b.mixer && a.washColour == b.washColour && a.solidColour == b.solidColour && a.look === b.look
    }
    private var numbers: [Double] { [exposure, dehaze, texture, grain, brightness, contrast, highlights, shadows, warmth, tint, saturation, vibrance, hue, sharpness, blur, bokeh, wash, lookAmount, solid] }
    /// Changes that need the pixels around a spot, or its place in the photo, so a table of colours cannot hold them.
    public var changesDetail: Bool { sharpness != 0 || texture != 0 || dehaze != 0 || grain != 0 }
    public var changesColour: Bool { [exposure, brightness, contrast, highlights, shadows, warmth, tint, saturation, vibrance, hue, wash].contains { $0 != 0 } || !curves.isEmpty || !mixer.isEmpty || (look != nil && lookAmount != 0) }
}

/// A smooth line through the points of a curve that never overshoots them, as 256 steps.
public func curveTable(_ points: [Point]) -> [Double] {
    let p = points.sorted { $0.x < $1.x }, n = p.count
    if n < 2 { return (0..<256).map { Double($0) / 255 } }
    let slope = (0..<n - 1).map { (p[$0 + 1].y - p[$0].y) / max(1e-6, p[$0 + 1].x - p[$0].x) }
    let bends = (0..<n).map { i in let a = i > 0 ? slope[i - 1] : slope[i], b = i < n - 1 ? slope[i] : a; return a * b <= 0 ? 0 : 2 * a * b / (a + b) }
    return (0..<256).map { k in
        let x = Double(k) / 255
        if x <= p[0].x { return clamp(p[0].y) }
        if x >= p[n - 1].x { return clamp(p[n - 1].y) }
        let i = p.firstIndex { $0.x > x }! - 1, d = p[i + 1].x - p[i].x, t = (x - p[i].x) / d, u = 1 - t
        return clamp(p[i].y * (1 + 2 * t) * u * u + d * bends[i] * t * u * u + p[i + 1].y * t * t * (3 - 2 * t) - d * bends[i + 1] * t * t * u)
    }
}
private func along(_ table: [Double]?, _ v: Double) -> Double { guard let table else { return v }; let f = clamp(v) * 255, i = min(254, Int(f)); return mix(table[i], table[i + 1], f - Double(i)) }

private func toHsl(_ c: RGB) -> (h: Double, s: Double, l: Double) {
    let top = c.max(), low = c.min(), d = top - low, l = (top + low) / 2
    if d < 1e-6 { return (0, 0, l) }
    let h = top == c.x ? ((c.y - c.z) / d + 6).truncatingRemainder(dividingBy: 6) : top == c.y ? (c.z - c.x) / d + 2 : (c.x - c.y) / d + 4, room = 1 - abs(2 * l - 1)
    return (h * 60, d / (room == 0 ? 1 : room), l)
}
private func fromHsl(_ h: Double, _ s: Double, _ l: Double) -> RGB {
    let c = (1 - abs(2 * l - 1)) * s
    func f(_ n: Double) -> Double { let k = (n + h / 60 + 12).truncatingRemainder(dividingBy: 6); return l - c / 2 + c * clamp(min(k, 4 - k)) }
    return clamped(RGB(f(2), f(0), f(4)))
}
/// Eight colours that can be changed on their own. Neighbours share the hues between them, so nothing bands.
public let HUES: [(name: String, at: Double)] = [("red", 0), ("orange", 30), ("yellow", 60), ("green", 120), ("aqua", 180), ("blue", 225), ("purple", 275), ("pink", 325)]
private func mixHues(_ c: RGB, _ mixer: [String: [Double]], _ turn: Double) -> RGB {
    var (h, s, l) = toHsl(c)
    if s < 0.004 { return c }
    var dh = 0.0, ds = 0.0, dl = 0.0
    if !mixer.isEmpty {
        let i = HUES.lastIndex { h >= $0.at } ?? 0, a = HUES[i], b = HUES[(i + 1) % 8], t = (h - a.at) / (b.at - a.at + 360).truncatingRemainder(dividingBy: 360)
        for (name, part) in [(a.name, 1 - t), (b.name, t)] { if let m = mixer[name] { dh += m[0] * part; ds += m[1] * part; dl += m[2] * part } }
    }
    let strong = min(1, (c.max() - c.min()) * 4) // near-greys barely move, which keeps noise quiet
    h = (h + turn + dh * 0.45 + 720).truncatingRemainder(dividingBy: 360)
    s = clamp(s * (1 + ds / 100))
    l = clamp(l * (1 + dl / 100 * 0.6 * strong))
    return fromHsl(h, s, l)
}

/// Applies the sliders (-100 to 100) to sRGB colours (0 to 1). Made once for each set of sliders, then used many times.
public struct Adjuster {
    let m: Tone, gains: RGB, k: Double, open: Double, curves: [String: [Double]], film: RGB
    public init(_ m: Tone) {
        self.m = m
        let w = m.warmth / 100, t = m.tint / 100, g = RGB(1 + 0.6 * w + 0.12 * t, 1 - 0.2 * t, 1 - 0.6 * w + 0.12 * t)
        gains = g / luma(g)
        k = pow(2, m.brightness / 40)
        open = pow(2, m.exposure / 50) // two stops each way
        curves = m.curves.mapValues(curveTable)
        film = rgb(of: m.washColour)
    }
    public func callAsFunction(_ rgb: RGB) -> RGB {
        var c = rgb
        // This curve keeps black and white in place, so skies do not clip when they brighten.
        for i in 0..<3 { let l = clamp(pow(rgb[i], 2.2) * gains[i] * open); c[i] = pow(l * k / (1 + l * (k - 1)), 1 / 2.2) }
        let amount = m.contrast / 100
        for i in 0..<3 { c[i] = amount > 0 ? mix(c[i], bend(c[i]), amount) : mix(c[i], 0.5, -amount * 0.6) }
        let l = luma(c), lift = 1 + m.highlights / 100 * 0.45 * ramp(0.35, 1, l) + m.shadows / 100 * 0.9 * (1 - ramp(0, 0.55, l))
        c = clamped(c * lift)
        if !curves.isEmpty { for (i, name) in ["red", "green", "blue"].enumerated() { c[i] = along(curves["all"], along(curves[name], c[i])) } }
        let grey = luma(c), colourful = c.max() - c.min(), s = 1 + m.saturation / 100 + m.vibrance / 100 * (1 - colourful)
        c = clamped(RGB(repeating: grey) + (c - RGB(repeating: grey)) * max(0, s))
        if !m.mixer.isEmpty || m.hue != 0 { c = mixHues(c, m.mixer, m.hue) }
        if m.wash == 0 { return c }
        let to = film * (0.3 + 0.9 * luma(c))
        return clamped(c + (to - c) * (m.wash / 100))
    }
}

/// Warmth and tint that turn this colour into a grey: both sides of the gains in `Adjuster`, solved for equal red, green and blue.
public func neutralise(_ rgb: RGB) -> (warmth: Double, tint: Double) {
    let r = pow(max(rgb.x, 0.004), 2.2), g = pow(max(rgb.y, 0.004), 2.2), b = pow(max(rgb.z, 0.004), 2.2), p = 0.12 * r + 0.2 * g, q = 0.12 * b + 0.2 * g, d = 0.6 * r * q + 0.6 * b * p
    func limit(_ v: Double) -> Double { Double(round(half: min(100, max(-100, v * 100)))) }
    return (limit(((g - r) * q - (g - b) * p) / d), limit((0.6 * r * (g - b) + 0.6 * b * (g - r)) / d))
}
/// A starting point for light and colour, on top of `m`. `weight` says how much each pixel counts, from 0 to 1. Nothing when none counts.
public func autoTone(_ rgba: [UInt8], _ m: Tone = Tone(), weight: ((Int) -> Double)? = nil) -> Tone? {
    var bins = [Double](repeating: 0, count: 256), all = 0.0, colourful = 0.0
    for i in 0..<rgba.count / 4 {
        let w = weight?(i) ?? 1
        if w == 0 || rgba[i * 4 + 3] == 0 { continue }
        let c = RGB(Double(rgba[i * 4]), Double(rgba[i * 4 + 1]), Double(rgba[i * 4 + 2]))
        bins[min(255, Int(luma(c)))] += w; all += w; colourful += (c.max() - c.min()) / 255 * w
    }
    if all < 1 { return nil }
    func at(_ share: Double) -> Double { var sum = 0.0; for i in 0..<256 { sum += bins[i]; if sum >= all * share { return Double(i) / 255 } }; return 1 }
    func within(_ v: Double, _ a: Double, _ b: Double) -> Double { Double(round(half: min(b, max(a, v)))) }
    func odds(_ v: Double) -> Double { let l = pow(min(0.98, max(0.02, v)), 2.2); return l / (1 - l) }
    let dark = at(0.1)
    colourful /= all
    var t = m
    t.exposure = 0
    // Only part of the way to the middle, so a night photo stays a night photo.
    t.brightness = within(40 * log2(odds(0.46) / odds(at(0.5))) * 0.45, -35, 45)
    t.contrast = within((0.72 - (at(0.9) - dark)) * 60, 0, 30)
    t.highlights = within((at(0.99) - 0.93) * -500, -35, 0)
    t.shadows = within((0.12 - dark) * 250, 0, 30)
    t.dehaze = within((at(0.01) - 0.12) * 160, 0, 40)
    t.vibrance = colourful < 0.02 ? 0 : within((0.3 - colourful) * 100, 0, 25)
    return t
}

// Built-in filters, written for PhotoMini as formulas: nothing here is copied from a LUT pack.
private typealias Step = (RGB) -> RGB
private func recipe(_ set: (inout Tone) -> Void) -> Step { var m = Tone(); set(&m); let a = Adjuster(m); return { a($0) } }
private func split(_ dark: RGB, _ light: RGB, _ amount: Double) -> Step { { c in clamped(c + (dark + (light - dark) * luma(c) - RGB(repeating: 0.5)) * amount) } }
private func fade(_ floor: Double, _ ceiling: Double) -> Step { { RGB(repeating: floor) + $0 * (ceiling - floor) } }
private func mono(_ w: RGB) -> Step { { c in RGB(repeating: clamp((c * w).sum())) } }
private func chain(_ steps: Step...) -> Step { { c in steps.reduce(c) { $1($0) } } }
public let GROUPS = ["Portrait", "Landscape", "City and night", "Film", "Black and white", "Mine"]
private func key(_ name: String) -> String { name.lowercased().replacing(#/[^a-z0-9]+/#, with: "-") }
private func builtIn(_ group: String, _ name: String, _ colour: @escaping Step) -> Look { Look(key: key(name), name: name, group: group, colour: colour) }
public let LOOKS: [Look] = [
    builtIn("Landscape", "Golden hour", chain(recipe { $0.warmth = 45; $0.contrast = 18; $0.vibrance = 25; $0.highlights = -10 }, split(RGB(0.45, 0.42, 0.55), RGB(0.62, 0.54, 0.38), 0.3))),
    builtIn("City and night", "Teal and amber", chain(recipe { $0.contrast = 28; $0.vibrance = 15 }, split(RGB(0.3, 0.52, 0.62), RGB(0.66, 0.52, 0.36), 0.42))),
    builtIn("Landscape", "Moody green", chain(recipe { $0.contrast = 22; $0.saturation = -28; $0.brightness = -14 }, split(RGB(0.42, 0.54, 0.5), RGB(0.56, 0.54, 0.44), 0.34))),
    builtIn("City and night", "Night city", chain(recipe { $0.contrast = 30; $0.brightness = -18; $0.warmth = -22 }, split(RGB(0.38, 0.42, 0.72), RGB(0.56, 0.48, 0.62), 0.36))),
    builtIn("Film", "Faded print", chain(recipe { $0.saturation = -22; $0.warmth = 12 }, split(RGB(0.48, 0.5, 0.56), RGB(0.56, 0.52, 0.44), 0.24), fade(0.1, 0.94))),
    builtIn("Portrait", "Soft pastel", chain(recipe { $0.contrast = -25; $0.brightness = 22; $0.saturation = -12; $0.shadows = 20 }, split(RGB(0.56, 0.5, 0.56), RGB(0.54, 0.52, 0.5), 0.2))),
    builtIn("Portrait", "Rose dusk", chain(recipe { $0.contrast = 12; $0.tint = 24; $0.warmth = 14 }, split(RGB(0.52, 0.42, 0.6), RGB(0.6, 0.5, 0.5), 0.28))),
    builtIn("Landscape", "Arctic", chain(recipe { $0.warmth = -34; $0.contrast = 16; $0.brightness = 8; $0.saturation = -14 }, split(RGB(0.42, 0.5, 0.6), RGB(0.48, 0.52, 0.56), 0.22))),
    builtIn("Landscape", "Vivid", recipe { $0.contrast = 24; $0.vibrance = 55; $0.saturation = 10 }),
    builtIn("City and night", "Silver bleach", recipe { $0.contrast = 48; $0.saturation = -58 }),
    builtIn("Black and white", "Soft mono", chain(mono(RGB(0.35, 0.5, 0.15)), fade(0.05, 0.97))),
    builtIn("Black and white", "Hard mono", chain(mono(RGB(0.55, 0.4, 0.05)), recipe { $0.contrast = 70 })),
    builtIn("Black and white", "Sepia", chain(mono(RGB(0.4, 0.45, 0.15)), { c in RGB(clamp(c.x * 1.08 + 0.03), clamp(c.y * 0.93 + 0.01), clamp(c.z * 0.74)) })),
]
/// The filters packed in luts.bin: three bytes per colour. A table is unpacked the first time its filter is used.
public func unpackLooks(index: Data, bytes: Data) throws -> [Look] {
    struct Index: Decodable { struct Entry: Decodable { var name, group: String }; var size: Int; var looks: [Entry] }
    let index = try JSONDecoder().decode(Index.self, from: index), length = index.size * index.size * index.size * 3
    guard bytes.count >= length * index.looks.count else { throw Trouble("the filter file is incomplete") }
    return index.looks.enumerated().map { i, l in Look(key: key(l.name), name: l.name, group: l.group, size: index.size, table: widen([UInt8](bytes[bytes.startIndex + i * length..<bytes.startIndex + (i + 1) * length]))) }
}
/// Bytes to the four numbers per colour that `sample` reads, and back.
public func widen(_ bytes: [UInt8]) -> [Float] { (0..<bytes.count / 3 * 4).map { $0 % 4 == 3 ? 1 : Float(bytes[$0 / 4 * 3 + $0 % 4]) / 255 } }
public func narrow(_ table: [Float]) -> [UInt8] { (0..<table.count / 4 * 3).map { UInt8(round(half: Double(clamp(table[$0 / 3 * 4 + $0 % 3])) * 255)) } }

/// A message that a person can act on.
public struct Trouble: LocalizedError { public let errorDescription: String?; public init(_ text: String) { errorDescription = text } }

public let GRID = 25
/// Four numbers per colour, red changing fastest: the order that .cube files and graphics chips both use.
public func bake(_ m: Tone, _ n: Int = GRID) -> [Float] {
    let adjust = Adjuster(m), strength = m.lookAmount / 100, look = m.look, table = look.map { $0.colour == nil ? $0.table : [] } ?? []
    var out = [Float](repeating: 1, count: n * n * n * 4)
    out.withUnsafeMutableBufferPointer { b in
        let to = Shared(b)
        DispatchQueue.concurrentPerform(iterations: n) { blue in
            for g in 0..<n { for r in 0..<n {
                let c = adjust(RGB(Double(r), Double(g), Double(blue)) / Double(n - 1)), l = look == nil ? c : look!.colour?(c) ?? sample(table, look!.size, c), v = c + (l - c) * strength, at = ((blue * n + g) * n + r) * 4
                for i in 0..<3 { to.p[at + i] = Float(v[i]) }
            } }
        }
    }
    return out
}
/// Reads a colour from a table, blending its eight neighbours.
public func sample(_ table: [Float], _ n: Int, _ c: RGB) -> RGB {
    let f = clamped(c) * Double(n - 1), x = min(n - 2, Int(f.x)), y = min(n - 2, Int(f.y)), z = min(n - 2, Int(f.z)), fx = f.x - Double(x), fy = f.y - Double(y), fz = f.z - Double(z)
    func at(_ dx: Int, _ dy: Int, _ dz: Int) -> RGB { let p = (((z + dz) * n + y + dy) * n + x + dx) * 4; return RGB(Double(table[p]), Double(table[p + 1]), Double(table[p + 2])) }
    func between(_ a: RGB, _ b: RGB, _ t: Double) -> RGB { a + (b - a) * t }
    let near = between(between(at(0, 0, 0), at(1, 0, 0), fx), between(at(0, 1, 0), at(1, 1, 0), fx), fy), far = between(between(at(0, 0, 1), at(1, 0, 1), fx), between(at(0, 1, 1), at(1, 1, 1), fx), fy)
    return between(near, far, fz)
}

/// Reads a 3D .cube LUT. Throws a message a person can act on.
public func parseCube(_ text: String, name: String) throws -> Look {
    var size = 0, low = [0.0, 0, 0], high = [1.0, 1, 1], values: [Float] = []
    for line in text.split(whereSeparator: \.isNewline) {
        let words = line.split(whereSeparator: \.isWhitespace).map(String.init)
        guard let first = words.first, !first.hasPrefix("#"), first != "TITLE" else { continue }
        if first == "LUT_1D_SIZE" { throw Trouble("this is a 1D LUT, and PhotoMini reads 3D ones") }
        if first == "LUT_3D_SIZE" { size = words.count > 1 ? Int(words[1]) ?? 0 : 0; if size < 2 || size > 65 { throw Trouble("its grid must be 2 to 65") }; continue }
        if first == "DOMAIN_MIN" { low = words[1...].prefix(3).map { Double($0) ?? .nan }; continue }
        if first == "DOMAIN_MAX" { high = words[1...].prefix(3).map { Double($0) ?? .nan }; continue }
        if first.first!.isLetter || first.first == "_" { continue }
        let rgb = words.prefix(3).compactMap(Float.init)
        if rgb.count != 3 || !rgb.allSatisfy(\.isFinite) { throw Trouble("it holds a line that is not a colour") }
        values += rgb.map { clamp($0) } + [1]
        if size == 0 || values.count > size * size * size * 4 { throw Trouble("its size does not match its colours") }
    }
    if size == 0 || values.count != size * size * size * 4 { throw Trouble("its size does not match its colours") }
    if low != [0, 0, 0] || high != [1, 1, 1] { throw Trouble("it uses a colour range other than 0 to 1") }
    return Look(name: name, group: "Mine", size: size, table: values)
}
