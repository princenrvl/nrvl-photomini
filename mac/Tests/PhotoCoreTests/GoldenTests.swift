// Compares every ported function with the answers of the first PhotoMini. `golden.mjs` writes them.
import Foundation
import Testing
@testable import PhotoCore

private let golden = try! JSONSerialization.jsonObject(with: Data(contentsOf: Bundle.module.url(forResource: "golden", withExtension: "json")!)) as! [String: Any]
private func numbers(_ key: String) -> [Double] { golden[key] as! [Double] }
private let W = 96, H = 72, n = 64
private func noise(_ i: Int, _ k: Double = 1) -> Double { let v = sin(Double(i) * 12.9898 * k) * 43758.5453; return v - v.rounded(.down) }
private func photo() -> [UInt8] { (0..<W * H * 4).map { i in let p = i >> 2, x = p % W, y = p / W, c = i & 3; return c == 3 ? 255 : UInt8(min(255, 40 + Double(x) * 1.5 + Double(c * 30) + Double(((x >> 3) + (y >> 3)) % 2 * 40) + noise(p, Double(c + 1)) * 12)) } }
private let logits: [Float] = (0..<n * n).map { i in let x = Double(i % n), y = Double(i / n); return Float((14 - hypot(x - 30, y - 34)) * 0.4 + (noise(i) > 0.985 ? 9 : 0) - (noise(i, 3) > 0.985 ? 9 : 0)) }
private let near: [Float] = (0..<n * n).map { i in let x = Double(i % n), y = Double(i / n); return Float(min(1, y / Double(n) * 0.6 + (hypot(x - 30, y - 34) < 12 ? 0.35 : 0) + (hypot(x - 52, y - 12) < 5 ? 0.4 : 0))) }
private let sky: [Float] = (0..<n * n).map { $0 < n * 14 ? 1 : 0 }
private let clean = cleanLogits(logits, n, seed: 34 * n + 30), big = resample(clean, n, W, H, Area(0.1, 0.05, 0.8, 0.9)), alpha = toAlpha(big)
private let px = photo(), grey = (0..<W * H).map { (Float(px[$0 * 4]) * 0.3 + Float(px[$0 * 4 + 1]) * 0.59 + Float(px[$0 * 4 + 2]) * 0.11) / 255 }
private let hole = (0..<W * H).map { let x = $0 % W, y = $0 / W; return x > 40 && x < 52 && y > 30 && y < 40 }

/// The largest difference between two lists of numbers.
private func far<T: BinaryFloatingPoint>(_ a: [T], _ b: [Double]) -> Double { a.count == b.count ? zip(a, b).reduce(0) { max($0, abs(Double($1.0) - $1.1)) } : .infinity }
private func far(_ a: [UInt8], _ b: [Double]) -> Double { far(a.map(Double.init), b) }

@Test func masks() {
    #expect(far(clean, numbers("clean")) < 1e-3)
    let b = bounds(clean, n)!, g = golden["bounds"] as! [String: Double]
    #expect([b.x, b.y, b.w, b.h, b.area] == ["x", "y", "w", "h", "area"].map { g[$0]! })
    #expect(far(big, numbers("big")) < 1e-3)
    #expect(far(boxBlur(near, n, n, 5), numbers("blur")) < 1e-4)
    #expect(far(snapToEdges(alpha, grey, W, H, 3), numbers("snap")) < 5e-3)
    #expect(abs(iou(clean, logits) - (golden["iou"] as! Double)) < 1e-9)
    #expect(pickColour(px, W, H, 20, 20, 24, false).map { $0 ? 1.0 : 0 } == numbers("patch"))
    #expect(pickColour(px, W, H, 20, 20, 24, true).map { $0 ? 1.0 : 0 } == numbers("every"))
}
@Test func subjects() {
    #expect([isBackdrop(clean, n, near: near, sky: sky, n), isBackdrop(clean.map { -$0 }, n, near: near, sky: sky, n)] == golden["backdrop"] as! [Bool])
    #expect([isGround(clean, n) { near[$0] }, isGround(clean.indices.map { $0 > n * 40 ? 1 : -1 }, n) { near[$0] }] == golden["ground"] as! [Bool])
    #expect(standouts(near, n).map { [$0.x, $0.y] } == golden["standouts"] as! [[Double]])
}
@Test func crops() {
    let c = Area(100, 100, 400, 300)
    let all = [centredCrop(4000, 3000, 0.8), dragCrop(c, "se", 50, 20, 800, 600, 1.5), dragCrop(c, "nw", -350, 40, 800, 600, nil), dragCrop(c, "n", 0, -60, 800, 600, 4 / 3), dragCrop(c, "move", 900, -500, 800, 600, nil)]
    #expect(all.map { [$0.x, $0.y, $0.w, $0.h] } == golden["crops"] as! [[Double]])
    let head = frameHead(Area(400, 200, 200, 300), 0.82, 35 / 45, 1000, 1500), g = golden["head"] as! [String: Any], box = g["crop"] as! [String: Double]
    #expect(head.fits == g["fits"] as! Bool && [head.crop.x, head.crop.y, head.crop.w, head.crop.h] == ["x", "y", "w", "h"].map { box[$0]! })
    #expect(zip(PAPERS, golden["sheet"] as! [[[Double]]]).allSatisfy { p, g in far(sheetLayout([35, 45], p.mm).spots.flatMap { [$0.x, $0.y] }, g.flatMap { $0 }) < 1e-9 })
}
@Test func levels() {
    let all = [Level(angle: 7.5, vertical: 20, horizontal: -30, turn: 1, flip: true), Level(angle: -12), Level(vertical: 60, horizontal: 10, turn: 3)]
    for (g, want) in zip(all, golden["matrix"] as! [[Double]]) { #expect(far(g.matrix(1200, 800).m, want) < 1e-6) }
    let m = all[0].matrix(1200, 800), p = m.inverse.apply(m.apply(Point(300, 200)))
    #expect(abs(p.x - 300) < 1e-6 && abs(p.y - 200) < 1e-6)
}
@Test func repairs() {
    #expect(far(matte(px, alpha, alpha.map { abs($0 - 0.5) < 0.49 ? 1 : 0 }, W, H), numbers("matte")) < 0.02)
    var a = px, b = px, c = px
    #expect(heal(&a, hole, W, H) && healStroke(&b, W, H, [Point(20, 20), Point(50, 30)], 3) != nil && fillHole(&c, hole, W, H))
    #expect(far(a, numbers("healed")) <= 1)
    #expect(far(b, numbers("stroke")) <= 1)
    #expect(far(c, numbers("filled")) <= 1)
    #expect(far(lampLight(map: near, size: n, values: near.map { UInt8($0 * 255) }, vw: n, vh: n, Lamp(x: 0.4, y: 0.3, z: 0.5, r: 0.4), W, H), numbers("lamp")) < 1e-3)
}
@Test func colours() throws {
    var exposed = Tone(), light = Tone(), colour = Tone(), film = Tone(), curves = Tone(), mixer = Tone()
    exposed.exposure = 45; exposed.warmth = 10
    light.brightness = 40; light.contrast = 20; light.highlights = -30; light.shadows = 50
    colour.warmth = 45; colour.tint = -20; colour.saturation = 30; colour.vibrance = -40; colour.hue = 60
    film.wash = 70; film.washColour = "#2244aa"; film.contrast = -30
    curves.curves = ["all": [Point(0, 0.1), Point(0.4, 0.3), Point(1, 1)], "red": [Point(0, 0), Point(0.5, 0.7), Point(1, 0.9)]]
    mixer.mixer = ["red": [40, 20, -30], "blue": [-60, 50, 40]]
    let want = golden["adjust"] as! [String: [[Double]]]
    for (name, m) in ["exposed": exposed, "light": light, "colour": colour, "film": film, "curves": curves, "mixer": mixer] {
        let a = Adjuster(m)
        for i in 0..<40 { let c = a(RGB(noise(i, 5), noise(i, 7), noise(i, 11))); #expect(far([c.x, c.y, c.z], want[name]![i]) < 1e-4, "\(name) \(i)") }
    }
    #expect(far(curveTable([Point(0, 0.1), Point(0.3, 0.5), Point(0.6, 0.4), Point(1, 0.95)]), numbers("curve")) < 1e-4)
    let src = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../src")
    let packed = try unpackLooks(index: Data(contentsOf: src.appending(path: "luts.json")), bytes: Data(contentsOf: src.appending(path: "luts.bin"))), tables = golden["looks"] as! [String: [Double]]
    #expect(LOOKS.count + packed.count == 56)
    for l in LOOKS + [packed.first!, packed.last!] {
        var m = Tone(); m.look = l; m.lookAmount = 80; m.brightness = 10
        #expect(far(bake(m).enumerated().filter { $0.offset % 997 < 3 }.map(\.element), tables[l.key!]!) < 1e-4, "\(l.name)")
    }
    let tint = [1.1, 0.8, 0.5], other = px.enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8(min(255, Double(v) * tint[i % 4]).rounded(.toNearestOrEven)) }
    #expect(far(matchTable(px, other, 9), numbers("match")) < 1e-3)
}
@Test func lightHelpers() {
    let white = golden["white"] as! [[Double]], auto = golden["auto"] as! [[String: Double]], dim = px.enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8((Double(v) * 0.3).rounded(.toNearestOrEven)) }
    for (c, want) in zip([RGB(0.8, 0.7, 0.5), RGB(0.4, 0.5, 0.6), RGB(0.9, 0.2, 0.2)], white) { let g = neutralise(c); #expect([g.warmth, g.tint] == want) }
    for (t, want) in zip([autoTone(px)!, autoTone(dim, weight: { Double($0 % W) / Double(W) })!], auto) {
        #expect(["brightness": t.brightness, "contrast": t.contrast, "highlights": t.highlights, "shadows": t.shadows, "dehaze": t.dehaze, "vibrance": t.vibrance] == want)
    }
    #expect(autoTone(px, weight: { _ in 0 }) == nil)
    let h = hazeOf(px, W, H), want = golden["haze"] as! [String: [Double]]
    #expect(far(h.map, want["map"]!) < 1e-3 && far(h.air, want["air"]!) < 1e-4)
    let l = countLevels(px.enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8(clamping: Int(v) * 2 - 100) }), g = golden["levels"] as! [String: Any]
    #expect(l.bins == g["bins"] as! [[Int]] && l.dark == g["dark"] as! Double && l.bright == g["bright"] as! Double)
}
private func wall(_ a: Double) -> [UInt8] {
    let c = cos(a * .pi / 180), s = sin(a * .pi / 180)
    return (0..<480 * 360 * 4).map { i in
        let p = i >> 2, x = Double(p % 480 - 240), y = Double(p / 480 - 180), u = (x * c + y * s + 800).truncatingRemainder(dividingBy: 100), v = (y * c - x * s + 720).truncatingRemainder(dividingBy: 120)
        return i & 3 == 3 ? 255 : UInt8(round(half: 190 - 140 * clamp(min(u, 48 - u) + 0.5) * clamp(min(v, 72 - v) + 0.5)))
    }
}
@Test func culling() {
    let shots = [(0.0, 1.0), (0, 0.4), (0, 1.6), (2, 1), (37, 1)].map { a, k in look(wall(a).enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8(min(255, Double(v) * k).rounded(.toNearestOrEven)) }, 480, 360) }
    for (s, want) in zip(shots, golden["looks5"] as! [[Double]]) { #expect(far([s.sharp, s.high, s.full] + s.shape.enumerated().filter { $0.offset % 97 == 0 }.map(\.element) + s.tint, want) < 1e-6) }
    #expect(far(shots.map { alike(shots[0], $0) }, numbers("alike")) < 1e-6)
    #expect(group([0, 1, 4, 3, 2, 0].enumerated().map { i, k in var s = shots[k]; s.time = i == 5 ? 5000 : Double(i); return s }) == golden["groups"] as! [[Int]])
    var red = shots[1]; red.tint = red.tint.enumerated().map { $1 + [0.2, -0.1, -0.1][$0 % 3] }
    #expect(group([shots[0], red]) == golden["tinted"] as! [[Int]] && group([shots[0], red]).count == 2)
    let made = [(3.0, 0.9, 0.0), (3.2, 0.9, 0.2), (3.1, 0.4, 0), (2, 0.9, 0), (3.5, 0.9, 0), (2.9, 0.9, 0)].enumerated().map { i, v in Shot(sharp: v.0, high: v.1, full: v.2, shut: i == 4) }
    var soft = made[0]; soft.sharp = 0.1
    for (list, want) in zip([made, Array(made[1...2]), [made[4]], [soft], [made[2]]], golden["picks"] as! [[String: Any]]) { let c = choose(list); #expect(c.keep == want["keep"] as! Int && c.notes == want["notes"] as! [String], "\(c)") }
    #expect(look([9, 9, 9, 255], 1, 1).sharp.isFinite)
}
@Test func makeItBest() {
    for (a, want) in zip([-8.0, -3, 0, 5, 11], golden["straight"] as! [Double]) { let v = straighten(wall(a), 480, 360); #expect(abs(v - want) < 0.051 && abs(v + a) < 0.5, "\(a) gave \(v), not \(want)") }
    #expect(straighten(px, 1, 1) == 0)
    func changed(_ k: Double, _ plus: Double) -> [UInt8] { px.enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8(min(255, plus + Double(v) * k).rounded(.toNearestOrEven)) } }
    let orange = px.enumerated().map { i, v in i % 4 == 3 ? 255 : UInt8(min(255, Double(v) * [1, 0.7, 0.45][i % 4]).rounded(.toNearestOrEven)) }
    let keys: [(WritableKeyPath<Tone, Double>, String)] = [(\.brightness, "brightness"), (\.contrast, "contrast"), (\.highlights, "highlights"), (\.shadows, "shadows"), (\.vibrance, "vibrance"), (\.exposure, "exposure"), (\.dehaze, "dehaze"), (\.warmth, "warmth"), (\.tint, "tint")]
    for (p, want) in zip([px, changed(0.3, 0), changed(0.3, 170), orange], golden["best"] as! [[String: Any]]) {
        let f = fixLight(p)
        for (name, set) in ["light": f.light, "haze": f.haze, "cast": f.cast] { #expect(Dictionary(uniqueKeysWithValues: set.map { s in (keys.first { $0.0 == s.key }!.1, s.value) }) == want[name] as? [String: Double] ?? [:], "\(name)") }
    }
}
@Test func cubes() throws {
    let look = try parseCube("TITLE \"x\"\nLUT_3D_SIZE 2\n" + (0..<8).map { "\($0 & 1) \($0 >> 1 & 1) \($0 >> 2)" }.joined(separator: "\n"), name: "Plain")
    let c = sample(look.table, 2, RGB(0.2, 0.5, 0.9))
    #expect(far([c.x, c.y, c.z], [0.2, 0.5, 0.9]) < 1e-6)
    for bad in ["LUT_1D_SIZE 4", "LUT_3D_SIZE 1", "LUT_3D_SIZE 2\n0 0 0", "LUT_3D_SIZE 2\n0 0 oops", "DOMAIN_MAX 2 2 2\nLUT_3D_SIZE 2\n" + String(repeating: "0 0 0\n", count: 8)] { #expect(throws: Trouble.self) { try parseCube(bad, name: "Bad") } }
}
