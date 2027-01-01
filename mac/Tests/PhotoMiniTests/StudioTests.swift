// Drives the whole app without a window: pointer, tools, light, files, projects, styles and exports.
import AppKit
import AVFoundation
import PhotoCore
import Testing
@testable import PhotoMini

let FIXTURES = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../test/fixtures").standardizedFileURL
struct Answers: Asker {
    var folderURL: URL, files: [URL] = []
    func open(_ kind: Pick, many: Bool) async -> [URL] { files }
    func save(_ name: String, _ ext: String, in folder: URL) async -> URL? { folderURL.appending(path: name.hasSuffix(".\(ext)") ? name : "\(name).\(ext)") }
    func folder() async -> URL? { folderURL }
    func discard() -> Bool { true }
}
typealias Draw = (CGContext) -> Void
func ink(_ hex: String) -> CGColor { let c = rgb(of: hex); return CGColor(srgbRed: c.x, green: c.y, blue: c.z, alpha: 1) }
/// A picture drawn with the origin at the top left.
func drawn(_ w: Int, _ h: Int, _ paint: Draw) -> Data {
    let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: SRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
    paint(c)
    return NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!
}
/// A sky over grass, with red balls standing out.
func balls(w: Double = 900, h: Double = 600, _ list: [(Double, Double, Double)]) -> Draw { { c in
    c.drawLinearGradient(CGGradient(colorsSpace: SRGB, colors: [ink("#9cc4ea"), ink("#dcebf7")] as CFArray, locations: nil)!, start: .zero, end: CGPoint(x: 0, y: h * 0.8), options: [])
    c.setFillColor(ink("#5d7a3a")); c.fill(CGRect(x: 0, y: h * 0.8, width: w, height: h * 0.2))
    for (x, y, r) in list {
        c.saveGState(); c.addEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)); c.clip()
        c.drawRadialGradient(CGGradient(colorsSpace: SRGB, colors: [ink("#ff8a70"), ink("#e02a1c"), ink("#b01208")] as CFArray, locations: [0, 0.5, 1])!, startCenter: CGPoint(x: x - r * 0.3, y: y - r * 0.3), startRadius: 0, endCenter: CGPoint(x: x, y: y), endRadius: r, options: .drawsAfterEndLocation)
        c.restoreGState()
    }
} }
struct Shot {
    let px: Pixels
    subscript(_ x: Double, _ y: Double) -> [Int] { let i = (min(px.h - 1, Int(y * Double(px.h))) * px.w + min(px.w - 1, Int(x * Double(px.w)))) * 4; return px.rgba[i..<i + 4].map(Int.init) }
    /// The share of the picture that shows.
    var solid: Double { stride(from: 3, to: px.rgba.count, by: 4).reduce(0.0) { $0 + Double(px.rgba[$1]) } / 255 / Double(px.w * px.h) }
    func off(_ o: Shot, _ by: Int = 2) -> Double { Double(zip(px.rgba, o.px.rgba).reduce(0) { $0 + (abs(Int($1.0) - Int($1.1)) > by ? 1 : 0) }) / Double(px.rgba.count) }
}
func near(_ a: [Int], _ b: [Int], _ d: Int = 3) -> Bool { zip(a, b).allSatisfy { abs($0 - $1) <= d } }
func light(_ c: [Int]) -> Int { c[0] + c[1] + c[2] }

/// The chip to test masking on: gpu, unless PHOTOMINI_CHIP says npu.
let CHIP = Brain.Chip(rawValue: ProcessInfo.processInfo.environment["PHOTOMINI_CHIP"] ?? "") ?? .gpu
@MainActor final class Rig {
    let s: Studio, out: URL
    static let shared = Rig()
    private init() {
        out = FileManager.default.temporaryDirectory.appending(path: "photomini-tests-\(UUID().uuidString)")
        try! FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let name = out.lastPathComponent
        UserDefaults.standard.removePersistentDomain(forName: name)
        s = Studio(settings: UserDefaults(suiteName: name)!, folder: out.appending(path: "kept"))
        s.ask = Answers(folderURL: out)
        s.resized(1600, 1000, 2)
    }
    func ready() async throws {
        if s.ai == .loading { s.chip = CHIP; await s.startAI() }
        for _ in 0..<4800 where s.ai != .ready || s.preparing { try await Task.sleep(for: .milliseconds(50)) }
        #expect(s.ai == .ready)
        if s.chip == .npu { let now = await s.brain.chip; #expect(now == .npu, "the NPU gave up") }
    }
    /// Opens a photo with every choice back at its start.
    func open(_ data: Data, _ name: String = "test.png") async throws {
        await s.settled()
        s.mode = .mask; s.tool = .smart; s.reach = .auto; s.result = .overlay; s.action = .add; s.range = .colour; s.tolerance = 28; s.format = nil; s.limit = nil; s.ratio = "free"; s.wipe = nil; s.toast = nil; s.lesson = nil; s.quality = 82
        s.photo?.exported = s.doc
        await s.open(data, name)
    }
    func draw(_ w: Int, _ h: Int, name: String = "test.png", _ paint: Draw) async throws { try await open(drawn(w, h, paint), name) }
    func screen(_ x: Double, _ y: Double) -> Point { s.toScreen(Point(x * s.photo!.w, y * s.photo!.h)) }
    func hover(_ x: Double, _ y: Double) async { s.pointerMoved(screen(x, y)); await s.lookTask?.value }
    func click(_ x: Double, _ y: Double, _ press: Press = Press()) async { let p = screen(x, y); s.pointerMoved(p, press); s.pointerDown(p, press); s.pointerUp(p, press); await s.settled() }
    func drag(_ pts: (Double, Double)..., press: Press = Press()) async {
        let p = pts.map { screen($0.0, $0.1) }
        s.pointerMoved(p[0], press); s.pointerDown(p[0], press)
        for (a, b) in zip(p, p.dropFirst()) { for k in 1...4 { let t = Double(k) / 4; s.pointerMoved(Point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t), press) } }
        s.pointerUp(p.last!, press)
        await s.settled()
    }
    func set(_ key: WritableKeyPath<Tone, Double>, _ v: Double) { s.slide { $0.tone[keyPath: key] = v }; s.commit() }
    func file(_ result: Result? = nil) async throws -> Shot { if let result { s.result = result }; return Shot(px: try decode(try await s.makeFile(nil, nil, .png), "x.png")) }
    func seen() -> Shot { let l = s.render(); return Shot(px: Pixels(rgba: Data(s.gpu.read(l)), w: l.w, h: l.h, from: (l.w, l.h))) }
    func undoAll() { while !s.past.isEmpty { s.undo() } }
    func saved(_ name: String) throws -> Data { try Data(contentsOf: out.appending(path: name)) }
    /// Keeps a picture for a person to look at when PHOTOMINI_SHOTS names a folder.
    func keep(_ name: String, _ a: Shot) { if let f = ProcessInfo.processInfo.environment["PHOTOMINI_SHOTS"] { try? encode(pixels: [UInt8](a.px.rgba), w: a.px.w, h: a.px.h, type: "public.png", quality: 1).write(to: URL(filePath: f).appending(path: "\(name).png")) } }
}

@MainActor @Suite(.serialized) struct StudioTests {
    let r = Rig.shared
    var s: Studio { r.s }

    @Test func masksByHoverAndClick() async throws {
        try await r.open(Data(contentsOf: FIXTURES.appending(path: "coffee.png")), "coffee.png"); try await r.ready()
        await r.hover(0.45, 0.45)
        #expect(s.hover?.op != nil); #expect(s.chipText?.contains("Add") == true, "\(s.chipText ?? "none")")
        r.keep("hover", r.seen())
        await r.click(0.45, 0.45)
        var o = try await r.file(.cutout)
        #expect(o.px.w == 600 && o.px.h == 400); #expect(o[0, 0][3] == 0 && o.solid > 0.005 && o.solid < 0.6, "\(o.solid)")
        r.keep("click", o); s.result = .overlay; r.keep("masked", r.seen())
        await r.hover(0.452, 0.45)
        #expect(s.chipText?.contains("Remove") == true, "\(s.chipText ?? "none")")
        r.undoAll(); o = try await r.file(.photo); #expect(o.solid > 0.999)
        s.result = .cutout; await r.drag((0.27, 0.03), (0.72, 0.98)); o = try await r.file()
        #expect(o.solid > 0.02 && o.solid < 0.6, "box \(o.solid)")
        for reach in [Reach.part, .object, .background] { r.undoAll(); s.setReach(reach); await r.click(0.45, 0.45); let a = try await r.file().solid; #expect(a > 0.003 && a < 0.999, "\(reach) \(a)") }
    }
    @Test func drawsEveryShape() async throws {
        try await r.draw(900, 600, balls([(450, 300, 100)])); try await r.ready()
        s.result = .cutout
        for (tool, a, b, low, high) in [(Tool.shape, (0.4, 0.3), (0.6, 0.7), 0.075, 0.085), (.brush, (0.4, 0.5), (0.6, 0.5), 0.005, 0.4), (.linear, (0.3, 0.5), (0.7, 0.5), 0.4, 0.6), (.radial, (0.5, 0.5), (0.7, 0.8), 0.02, 0.5), (.ray, (0.1, 0.1), (0.8, 0.8), 0.01, 0.6), (.text, (0.2, 0.2), (0.8, 0.8), 0.02, 0.35)] {
            s.setTool(tool); await r.drag(a, b)
            let o = try await r.file()
            #expect(o.solid > low && o.solid < high, "\(tool) \(o.solid)"); r.keep("tool-\(tool.rawValue)", o); r.undoAll()
        }
        s.setTool(.lasso); await r.drag((0.4, 0.3), (0.6, 0.3), (0.6, 0.7), (0.4, 0.7))
        let lasso = try await r.file().solid; #expect(abs(lasso - 0.08) < 0.005, "\(lasso)")
        func grown(_ v: Double) async throws -> Double { s.slide({ $0.grow = v }, film: true); s.commit(); return try await r.file().solid }
        let big = try await grown(50), small = try await grown(-50); #expect(small < lasso && lasso < big, "\(small) \(big)")
        _ = try await grown(0); s.addOps(Op(.invert)); #expect(abs(try await r.file().solid + lasso - 1) < 0.02)
        r.undoAll(); s.setTool(.colour); await r.click(0.5, 0.5); let c = try await r.file().solid; #expect(c > 0.01 && c < 0.12, "colour \(c)"); r.undoAll()
        s.range = .light; await s.addBand(0, 0.33); let dark = try await r.file(); #expect(dark[0.05, 0.05][3] < 20 && dark[0.5, 0.65][3] > 150, "\(dark[0.5, 0.65])"); r.undoAll()
        s.setTool(.shape); await r.drag((0.2, 0.2), (0.6, 0.6)); s.action = .and; await r.drag((0.5, 0.5), (0.8, 0.8)); #expect(abs(try await r.file().solid - 0.01) < 0.002); s.action = .add
    }
    @Test func changesLightInsideAMask() async throws {
        try await r.draw(900, 600, balls([(450, 300, 100)]))
        let was = try await r.file()
        s.setTool(.radial); await r.drag((0.5, 0.35), (0.62, 0.55)); r.set(\.brightness, 80)
        let lit = try await r.file(); #expect(lit.solid > 0.999); #expect(light(lit[0.5, 0.35]) > light(was[0.5, 0.35]) + 60); #expect(near(lit[0.02, 0.9], was[0.02, 0.9], 1))
        for x in SLIDERS { r.undoAll(); r.set(x.key, x.high); #expect(try await r.file().off(was, 1) > 0.02, "\(x.name) does something") }
        r.undoAll(); #expect(near(try await r.file()[0.5, 0.35], was[0.5, 0.35], 0))
        // Handles move a shape, and a second mask works on its own.
        s.setTool(.shape); await r.drag((0.05, 0.02), (0.25, 0.98)); r.set(\.brightness, -80); s.newMask(); await r.drag((0.8, 0.02), (0.97, 0.98)); s.slide { $0.tone.wash = 100; $0.tone.washColour = "#ff0000" }; s.commit()
        let two = try await r.file(); #expect(light(two[0.1, 0.5]) < light(was[0.1, 0.5]) - 20); #expect(two[0.9, 0.5][1] < 10)
        await r.drag((0.885, 0.5), (0.5, 0.5)); let moved = try await r.file(); #expect(near(moved[0.9, 0.5], was[0.9, 0.5])); #expect(moved[0.48, 0.5][1] < 10); #expect(s.doc.masks.count == 3)
        s.removeMask(); #expect(s.doc.masks.count == 2)
    }
    @Test func lightHelpers() async throws {
        // A pale, warm scene with something in it that should be grey.
        try await r.draw(900, 600, { c in
            c.setFillColor(ink("#b09a70")); c.fill(CGRect(x: 0, y: 0, width: 900, height: 600))
            for i in 0..<9 { c.setFillColor(ink("#6a5a3c")); c.fill(CGRect(x: 40 + i * 100, y: 100, width: 20, height: 500)) }
            c.setFillColor(ink("#c8b48c")); c.fill(CGRect(x: 420, y: 260, width: 60, height: 60))
        })
        let was = try await r.file(); s.select(0); #expect(s.active.tone.isPlainLight)
        s.autoLight(); #expect(s.active.tone.contrast > 0 && s.active.tone.dehaze > 0); #expect(try await r.file().off(was) > 0.5)
        s.resetLight(); #expect(s.active.tone.isPlainLight); #expect(try await r.file().off(was, 0) == 0); s.undo(); #expect(s.active.tone.contrast > 0, "reset can be undone"); r.undoAll()
        let masks = s.doc.masks.count; s.setTool(.smart); s.pickWhite(); #expect(s.picking); await r.click(0.5, 290 / 600)
        let c = try await r.file()[0.5, 290 / 600]; #expect(c[0...2].max()! - c[0...2].min()! <= 6, "\(c)"); #expect(!s.picking && s.doc.masks.count == masks)
        r.set(\.texture, 30); let tone = s.active.tone; s.copyLook(); s.setTool(.shape); s.newMask(); await r.drag((0.1, 0.1), (0.4, 0.6)); s.pasteLook(); #expect(s.active.tone == tone && !s.active.ops.isEmpty)
        s.pickWhite(); s.setTool(.brush); #expect(!s.picking, "another tool stops the picking"); r.undoAll()
        s.countNow(); let before = s.levels; #expect(before?.bright == 0); r.set(\.exposure, 100); s.countNow(); #expect(s.levels != before && (s.levels?.bright ?? 0) > 0.005); r.undoAll()
    }
    /// A dark wall with windows that stands crooked.
    static let crooked: Draw = { c in
        c.setFillColor(ink("#4a4a4c")); c.fill(CGRect(x: 0, y: 0, width: 900, height: 600)); c.translateBy(x: 450, y: 300); c.rotate(by: 6 * .pi / 180); c.setFillColor(ink("#101012"))
        for x in -4...4 { for y in -3...3 { c.fill(CGRect(x: x * 130 - 30, y: y * 150 - 45, width: 60, height: 90)) } }
    }
    @Test func makesItBest() async throws {
        try await r.draw(900, 600, Self.crooked); s.select(0)
        await s.makeBest(); #expect(s.fixes.map(\.id) == ["straight", "light"], "\(s.fixes.map(\.name))"); #expect(abs(s.doc.level.angle + 6) < 0.5 && s.active.tone.exposure > 10); #expect(s.past.count == 1)
        s.setFix("straight", false); #expect(s.doc.level.isFlat && s.active.tone.exposure > 10); s.setFix("light", false); #expect(s.active.tone.isPlainLight); s.setFix("straight", true); #expect(!s.doc.level.isFlat && s.past.count == 1)
        await s.makeBest(); #expect(s.fixes.allSatisfy(\.on) && s.fixes.count == 2 && s.past.count == 1, "pressing again starts over")
        s.undo(); #expect(s.doc.level.isFlat && s.active.tone.isPlainLight && s.fixes.isEmpty); s.redo(); #expect(s.fixes.count == 2); r.set(\.contrast, 5); #expect(s.fixes.isEmpty, "a change of your own ends the switches"); r.undoAll()
        s.commit { $0.level.angle = 2 }; await s.makeBest(); #expect(s.doc.level.angle == 2, "keeps the angle you chose"); r.undoAll()
        try await r.open(Data(contentsOf: FIXTURES.appending(path: "coffee.png")), "coffee.png"); await s.makeBest(); #expect(s.doc.level.isFlat, "a round cup proves nothing"); r.undoAll()
    }
    @Test func choosesTheBestOfManyPhotos() async throws {
        let from = r.out.appending(path: "roll"), to = r.out.appending(path: "kept-photos"); for f in [from, to] { try FileManager.default.createDirectory(at: f, withIntermediateDirectories: true) }
        func write(_ name: String, _ paint: Draw) throws -> URL { let u = from.appending(path: name); try drawn(900, 600, paint).write(to: u); return u }
        let sharp = balls([(300, 250, 90), (600, 330, 60)]), soft = drawn(60, 40) { c in c.scaleBy(x: 1 / 15, y: 1 / 15); sharp(c) }, blurry = NSBitmapImageRep(data: soft)!.cgImage!
        let files = try [write("1.png") { c in c.translateBy(x: 0, y: 600); c.scaleBy(x: 1, y: -1); c.interpolationQuality = .high; c.draw(blurry, in: CGRect(x: 0, y: 0, width: 900, height: 600)) }, write("2.png", sharp), write("10.png") { c in c.setFillColor(ink("#335577")); c.fill(CGRect(x: 0, y: 0, width: 900, height: 600)); c.setFillColor(ink("#ffe0a0")); for i in 0..<9 { c.fill(CGRect(x: i * 100, y: i * 60, width: 50, height: 40)) } }]
        let bad = from.appending(path: "bad.jpg"); try Data("no".utf8).write(to: bad)
        try Data("mine".utf8).write(to: to.appending(path: "2.png"))
        await s.cullPhotos(files + [bad])
        #expect(s.panel == .cull && s.cull.groups.map { $0.map(\.url.lastPathComponent) } == [["1.png", "2.png"], ["10.png"]], "\(s.cull.groups.map { $0.map(\.url.lastPathComponent) })")
        #expect(s.cull.all.map(\.keep) == [false, true, true] && s.cull.all[0].note == "Less sharp" && s.cull.unread == ["bad.jpg"], "\(s.cull.all.map(\.note))")
        s.setKept(s.cull.all[2].id, false)
        s.ask = Answers(folderURL: to); await s.copyKept(); s.ask = Answers(folderURL: r.out)
        // A taken name gets a number, and the photos that were there stay as they were.
        #expect(try FileManager.default.contentsOfDirectory(atPath: to.path).sorted() == ["2 2.png", "2.png"] && Data(contentsOf: to.appending(path: "2.png")) == Data("mine".utf8) && Data(contentsOf: to.appending(path: "2 2.png")) == Data(contentsOf: files[1]))
        #expect(s.panel == nil && s.toast?.text == "1 of 1 photos copied." && FileManager.default.fileExists(atPath: files[0].path))
        // Your own photos in a folder that PHOTOMINI_CULL names.
        guard let own = ProcessInfo.processInfo.environment["PHOTOMINI_CULL"] else { return }
        let t = Date(); await s.cullPhotos(try FileManager.default.contentsOfDirectory(at: URL(filePath: own), includingPropertiesForKeys: nil)); print("cull seconds", Date().timeIntervalSince(t))
        for g in s.cull.groups { print("cull", g.map { "\($0.url.lastPathComponent) \($0.keep ? "KEEP" : "") \($0.note)" }) }
        s.panel = nil
    }
    @Test func makesSidewaysPhotosUpright() async throws {
        // A crop has to keep the same part of the picture through every turn.
        try await r.draw(600, 900) { c in c.setFillColor(ink("#808080")); c.fill(CGRect(x: 0, y: 0, width: 600, height: 900)); c.setFillColor(ink("#e02020")); c.fill(CGRect(x: 120, y: 240, width: 100, height: 50)) }
        for n in 1...3 {
            s.commit { $0.crop = Area(120, 240, 100, 50) }
            await s.makeBest(turns: { _ in n }); #expect(s.doc.level.turn == n && s.fixes.first?.id == "turn"); s.fixes.dropFirst().forEach { s.setFix($0.id, false) }
            let f = try await r.file(); #expect(f.px.w == (n == 2 ? 100 : 50) && [0.1, 0.9].allSatisfy { near(f[$0, $0], [224, 32, 32], 8) }, "\(n): \(f.px.w) px, \(f[0.1, 0.1])"); r.undoAll()
        }
        // The real models, on photos in a folder that PHOTOMINI_TURNS names.
        guard let folder = ProcessInfo.processInfo.environment["PHOTOMINI_TURNS"] else { return }
        for f in try FileManager.default.contentsOfDirectory(at: URL(filePath: folder), includingPropertiesForKeys: nil).sorted(by: { $0.path < $1.path }) {
            try await r.open(Data(contentsOf: f), f.lastPathComponent); await s.makeBest(); print("best:", f.lastPathComponent, s.fixes.map(\.name), "turn", s.doc.level.turn); r.undoAll()
        }
    }
    @Test func filtersCubesAndSecondPhotos() async throws {
        try await r.draw(900, 600, balls([(450, 300, 100)])); let was = try await r.file()
        #expect(s.looks.count >= 56); s.select(0)
        s.commit(s.edit { m in m.tone.look = s.looks.first { $0.name == "Soft mono" } }); let grey = try await r.file()[0.5, 0.5]; #expect(grey[0...2].max()! - grey[0...2].min()! <= 2, "\(grey)")
        var cube = "LUT_3D_SIZE 2\n"; for b in 0...1 { for g in 0...1 { for x in 0...1 { cube += "\(b) \(g) \(x)\n" } } }
        await s.open(Data(cube.utf8), "swap.cube"); let p = was[0.5, 0.5]; #expect(near(try await r.file()[0.5, 0.5], [p[2], p[1], p[0], 255])); r.undoAll()
        let blue = r.out.appending(path: "blue.png"); try drawn(40, 40) { $0.setFillColor(ink("#0000ff")); $0.fill(CGRect(x: 0, y: 0, width: 40, height: 40)) }.write(to: blue)
        s.setTool(.shape); await r.drag((0.4, 0.3), (0.6, 0.7)); await s.usePicture(blue, .blend); s.commit(s.edit { $0.blend = "source-over" })
        let b = try await r.file(); #expect(near(b[0.5, 0.5], [0, 0, 255, 255])); #expect(near(b[0.02, 0.02], was[0.02, 0.02], 0)); r.undoAll()
        let sunset = r.out.appending(path: "sunset.png"); try drawn(300, 200) { $0.drawLinearGradient(CGGradient(colorsSpace: SRGB, colors: [ink("#e8a03c"), ink("#5a1f10")] as CFArray, locations: nil)!, start: .zero, end: CGPoint(x: 0, y: 200), options: []) }.write(to: sunset)
        await s.usePicture(sunset, .match); let m = try await r.file()[0.05, 0.1]; #expect(m[0] > m[2] + 40, "\(m)")
    }
    @Test func findsSubjectsAndIdeas() async throws {
        try await r.draw(900, 600, balls([(300, 230, 110), (690, 210, 90)])); try await r.ready()
        #expect(await s.addFound("subjects")); let o = try await r.file(.mask); r.keep("subjects", o)
        for (x, y) in [(300.0, 230.0), (690, 210)] { #expect(o[x / 900, y / 600][0] > 220) }; for (x, y) in [(495.0, 230.0), (60, 60), (480, 560)] { #expect(o[x / 900, y / 600][0] < 30, "\(x) \(y) \(o[x / 900, y / 600])") }
        r.undoAll(); s.result = .overlay
        s.popup = .find; await s.showIdeas(); s.popup = nil; let names = s.ideas.map(\.name); print("Ideas:", names); #expect(names.contains("Main subject") && names.contains("Shadows") && !s.ideas.contains(where: \.waiting))
        let plain = r.seen(); s.pointAt(s.ideas.first { $0.name == "Main subject" }); #expect(r.seen().off(plain) > 0.02); s.pointAt(nil)
        await s.takeIdea(s.ideas.first { $0.name == "Main subject" }!); await s.settled(); #expect(s.past.count == 1)
    }
    @Test func buildsEveryQuickStyle() async throws {
        try await r.draw(900, 600, balls([(450, 300, 130)])); try await r.ready(); let was = try await r.file(.photo)
        for q in QUICK where !["double", "sticker", "match"].contains(q.id) {
            await s.applyStyle(q.id); await s.settled()
            #expect(s.past.count == 1, "\(q.name): \(s.toast?.text ?? "")"); let o = try await r.file(); #expect(o.off(was) > 0.02, "\(q.name)"); r.keep("style-\(q.id)", o); r.undoAll(); s.result = .photo
        }
        let pic = s.gpu.picture([UInt8](repeating: 200, count: 10000), 50, 50); for id in ["double", "sticker"] { await s.applyStyle(id, pic); await s.settled(); #expect(s.past.count == 1, "\(id): \(s.toast?.text ?? "")"); r.undoAll() }
    }
    @Test func movesALightAndSurvivesAProjectFile() async throws {
        try await r.draw(900, 600, name: "balls.png", balls([(300, 230, 110), (690, 210, 90)])); try await r.ready(); let was = try await r.file(.photo)
        s.setTool(.lamp); await r.click(240 / 900, 200 / 600); var o = try await r.file(); func gain(_ x: Double, _ y: Double) -> Int { light(o[x / 900, y / 600]) - light(was[x / 900, y / 600]) }
        #expect(gain(300, 230) > 25 && gain(300, 230) > gain(690, 210) * 3, "\(gain(300, 230)) \(gain(690, 210))"); r.keep("lamp", o)
        await r.drag((240 / 900, 200 / 600), (640 / 900, 190 / 600)); o = try await r.file(); #expect(gain(690, 210) > 25 && gain(690, 210) > gain(240, 200) * 3); #expect(s.doc.masks.count == 2)
        s.commit { $0.level.angle = 4 }; s.commit { $0.crop = Area(50, 40, 700, 500) }; o = try await r.file()
        await s.saveProject(); #expect(s.toast?.text.contains("saved") == true, "\(s.toast?.text ?? "")"); #expect(!s.dirty)
        await s.open(r.out.appending(path: "balls.photomini")); let again = try await r.file(.photo); #expect(again.px.w == o.px.w && again.off(o) < 0.01, "\(again.off(o))"); #expect(s.doc.crop == Area(50, 40, 700, 500))
    }
    @Test func erasesAndHeals() async throws {
        try await r.draw(900, 600, balls([(300, 330, 60), (690, 300, 40)])); try await r.ready(); let was = try await r.file(.photo)
        s.setTool(.erase); await r.hover(690 / 900, 0.5); #expect(s.chipText?.contains("Erase") == true); await r.click(690 / 900, 0.5)
        var o = try await r.file(); var c = o[690 / 900, 0.5]; #expect(c[2] > 150 && c[0] < 215, "sky again \(c)"); #expect(o[300 / 900, 0.55][0] > 150); r.keep("erase", o)
        await r.drag((215 / 900, 0.55), (240 / 900, 0.4), (340 / 900, 0.4), (390 / 900, 0.55), (340 / 900, 0.68), (240 / 900, 0.68)); o = try await r.file(); c = o[300 / 900, 0.55]; #expect(c[2] > 150 && c[0] < 225, "\(c)")
        r.undoAll(); #expect(try await r.file().off(was, 0) == 0)
        s.setTool(.heal); s.brushSize = 40; await r.drag((0.77, 0.45), (0.77, 0.55)); #expect(s.past.count == 1); #expect(try await r.file().off(was) > 0.001); s.brushSize = 22
        r.undoAll(); s.setTool(.smart); await r.click(300 / 900, 0.55); s.setTool(.edges); await r.drag((0.265, 0.5), (0.265, 0.6)); #expect(s.past.count == 2, "\(s.toast?.text ?? "")")
    }
    @Test func cropsResizesAndCompresses() async throws {
        try await r.draw(900, 600, balls([(450, 300, 100)]))
        s.setMode(.crop); s.setRatio("1:1"); #expect(s.cropRect == Area(150, 0, 600, 600)); await r.drag((750 / 900, 1), (650 / 900, 0.8)); #expect(s.cropRect.w < 560 && s.cropRect.w == s.cropRect.h, "\(s.cropRect)")
        s.setMode(.resize); s.setSide(200, wide: true); #expect(s.outSize == (200, 200)); s.setMode(.compress)
        let (_, big) = (s.format = .jpeg, try await s.makeFile()); s.setLimit(5); let small = try await s.makeFile(); #expect(small.count <= 5000 && big.count > 0, "\(small.count)"); #expect(small.starts(with: [0xff, 0xd8])); s.setLimit(nil)
        s.format = .heic; #expect(String(decoding: try await s.makeFile()[4..<8], as: UTF8.self) == "ftyp")
        r.undoAll(); let was = try await r.file(.photo); s.turn(1); var o = try await r.file(); #expect(o.px.w == 600 && o.px.h == 900); s.turn(3); s.flip(); s.flip(); o = try await r.file(); #expect(o.off(was, 0) == 0)
        s.commit { $0.level.angle = 12; $0.level.vertical = 30 }; #expect(try await r.file().solid > 0.999, "no empty corners")
    }
    @Test func framesPassportPhotosAndPrintsThem() async throws {
        try await r.draw(1200, 1500, name: "face.png", balls(w: 1200, h: 1500, [(600, 600, 200)])); try await r.ready()
        await s.pickSize("print-35x45"); #expect(s.outSize == (413, 531)); #expect(s.toast?.text.contains("No face") == true, "\(s.toast?.text ?? "none")");
        s.setMode(.crop); await s.openSheet(); #expect(s.panel == .sheet && s.sheet != nil); #expect(s.sheetNote.hasPrefix("8 photos of 35 × 45 mm"), "\(s.sheetNote)")
        await s.saveSheet(); let d = try r.saved("face-print-sheet.jpg"), src = CGImageSourceCreateWithData(d as CFData, nil)!, info = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]; #expect(info[kCGImagePropertyDPIWidth] as? Double == 300); s.panel = nil
    }
    @Test(.enabled(if: CHIP == .npu)) func fallsBackToTheGraphicsChip() async throws {
        let brain = Brain()
        try await brain.moveToNPU { true }
        #expect(await brain.chip == .npu)
        await #expect(throws: (any Error).self) { try await brain.look(Tile(rgba: [UInt8](repeating: 9, count: 256), w: 8, h: 8)) } // the wrong size stops the NPU
        #expect(await brain.chip == .gpu)
        try await brain.look(Tile(rgba: [UInt8](repeating: 9, count: 1 << 22), w: 1024, h: 1024))
        _ = try await brain.predict(Prompt(points: [Point(0.5, 0.5)]))
    }
    @Test func masksOnTheProcessorAlone() async throws {
        let before = s.chip
        s.chip = .cpu; await s.startAI()
        try await r.open(Data(contentsOf: FIXTURES.appending(path: "coffee.png")), "coffee.png"); try await r.ready()
        #expect(s.chipInfo == "Masking on CPU")
        let start = ContinuousClock.now
        await r.hover(0.45, 0.45)
        print("CPU hover", ContinuousClock.now - start)
        await r.click(0.45, 0.45)
        let a = try await r.file(.cutout).solid; #expect(a > 0.005 && a < 0.6, "\(a)")
        s.chip = before; await s.startAI()
    }
    @Test func opensManyKindsOfFile() async throws {
        for (name, w) in [("cup.heic", 451), ("cup.tiff", 302)] { try await r.open(Data(contentsOf: FIXTURES.appending(path: name)), name); #expect(s.outSize.w == w) }
        try await r.open(Data("<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'><rect width='120' height='80' fill='#39c'/></svg>".utf8), "a.svg"); #expect(abs(s.photo!.w / s.photo!.h - 1.5) < 0.01); #expect(near(try await r.file(.photo)[0.5, 0.5], [51, 153, 204, 255], 2))
        // A JPEG tagged "rotate 90 degrees" comes in upright.
        let side = NSBitmapImageRep(data: drawn(40, 20) { $0.setFillColor(ink("#3399cc")); $0.fill(CGRect(x: 0, y: 0, width: 40, height: 20)) })!.representation(using: .jpeg, properties: [:])!, tag: [UInt8] = [255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]
        try await r.open(side[0..<2] + Data(tag) + side[2...], "side.jpg"); #expect(s.outSize == (20, 40))
        try await r.draw(40, 20) { $0.setFillColor(ink("#3399cc")); $0.fill(CGRect(x: 0, y: 0, width: 20, height: 20)) }; #expect(abs(try await r.file(.photo).solid - 0.5) < 0.02)
        let kept = s.photo; try await r.open(Data(contentsOf: FIXTURES.appending(path: "broken.jpg")), "broken.jpg"); #expect(s.photo === kept); #expect(s.toast?.text.contains("Could not open") == true, "\(s.toast?.text ?? "")")
        try await r.draw(1, 1) { $0.setFillColor(ink("#3399cc")); $0.fill(CGRect(x: 0, y: 0, width: 1, height: 1)) }; #expect(s.outSize == (1, 1)); #expect(try await r.file().px.w == 1)
        try await r.draw(9000, 3000) { $0.setFillColor(ink("#3399cc")); $0.fill(CGRect(x: 0, y: 0, width: 9000, height: 3000)) }; #expect(s.outSize.w == 8192)
    }
    @Test func masksAndExportsAFull8KPhoto() async throws {
        let data = drawn(7680, 4320) { $0.setFillColor(ink("#3399cc")); $0.fill(CGRect(x: 0, y: 0, width: 7680, height: 4320)); $0.setFillColor(ink("#ffaa00")); $0.fillEllipse(in: CGRect(x: 2740, y: 1060, width: 2200, height: 2200)) }
        let clock = ContinuousClock(); var t = clock.now; try await r.open(data, "big.png"); print("8K open", clock.now - t); try await r.ready(); print("8K ready to mask", clock.now - t)
        await r.click(0.5, 0.5); t = clock.now; for _ in 0..<60 { _ = s.render(); s.gpu.flush(wait: true) }; print("8K frame", (clock.now - t) / 60)
        t = clock.now; let o = try await r.file(.cutout); print("8K export", clock.now - t); let truth = Double.pi * 1100 * 1100 / (7680 * 4320); #expect(o.px.w == 7680 && abs(o.solid - truth) < 0.01, "\(o.solid) \(truth)")
    }
    @Test func zoomsComparesAndWalksHistory() async throws {
        try await r.draw(900, 600, balls([(300, 230, 110), (690, 210, 90)])); let fitted = s.cam.s
        s.setTool(.move); await r.click(0.3, 0.4); #expect(s.past.isEmpty); s.zoom(1.25); s.zoom(1.25); #expect(s.cam.s > fitted * 1.5); let x = s.cam.x; await r.drag((0.5, 0.5), (0.6, 0.5)); #expect(s.cam.x > x + 50); s.fit(); #expect(s.cam.s == fitted)
        r.set(\.saturation, -100); s.wipe = 0.5; s.result = .photo; let o = r.seen(), a = r.screen(300 / 900, 230 / 600), b = r.screen(690 / 900, 210 / 600), left = o[a.x / 1600, a.y / 1000], right = o[b.x / 1600, b.y / 1000]; #expect(left[0] - left[1] > 60, "\(left)"); #expect(abs(right[0] - right[1]) < 3, "\(right)"); r.keep("wipe", o); s.wipe = nil
        r.set(\.brightness, 30); s.setTool(.radial); await r.drag((0.4, 0.4), (0.5, 0.6)); let all = s.steps; #expect(zip(all, all.dropFirst()).map { describe($0, $1) } == ["Saturation -100", "Brightness 30", "Radial mask"], "\(zip(all, all.dropFirst()).map { describe($0, $1) })")
        s.jump(1); #expect(s.doc.masks[0].tone.brightness == 0 && s.steps.count == 4); s.jump(3); #expect(s.future.isEmpty && s.doc.masks.count == 2); s.jump(0); #expect(s.past.isEmpty)
        s.newMask(); s.commit(s.edit { m in m.tone.look = s.looks.first { $0.name == "Soft mono" } }); #expect(s.toast?.text.contains("mask is empty") == true, "\(s.toast?.text ?? "")"); s.toast?.action(); #expect(s.doc.active == 0 && s.active.tone.look != nil)
    }
    @Test func savesAMovingPhoto() async throws {
        try await r.draw(901, 601, name: "move.png", balls(w: 901, h: 601, [(450, 330, 130)])); try await r.ready(); await s.openMoving(); #expect(s.panel == .moving && s.scene != nil, "\(s.toast?.text ?? "")"); s.moveSeconds = 4
        await s.saveMoving(); let file = r.out.appending(path: "move-moving.mp4"), video = AVURLAsset(url: file); #expect(abs(try await video.load(.duration).seconds - 4) < 0.1); let size = try await video.loadTracks(withMediaType: .video)[0].load(.naturalSize); #expect(Int(size.width) % 2 == 0 && size.width > 600)
        let g = AVAssetImageGenerator(asset: video); g.requestedTimeToleranceBefore = .zero; g.requestedTimeToleranceAfter = .zero; func frame(_ t: Double) async throws -> [UInt8] { let i = try await g.image(at: CMTime(seconds: t, preferredTimescale: 600)).image; return [UInt8](try decode(NSBitmapImageRep(cgImage: i).representation(using: .png, properties: [:])!, "f.png").rgba) }
        let a = try await frame(0.9), b = try await frame(2.9); #expect(zip(a, b).filter { abs(Int($0) - Int($1)) > 12 }.count > a.count / 200, "the picture moves"); s.closeMoving()
    }
    @Test func teachesAndEditsMany() async throws {
        try await r.draw(900, 600, balls([(450, 300, 100)])); try await r.ready(); await s.startLesson("linear"); #expect(s.lesson?.i == 0); s.setTool(.linear); #expect(s.lesson?.i == 1); await r.drag((0.5, 0.05), (0.5, 0.5)); #expect(s.lesson?.i == 2); r.set(\.brightness, -45); #expect(s.lesson?.i == 3); await r.drag((0.5, 0.275), (0.5, 0.4)); #expect(s.lesson != nil && s.lesson?.step == nil, "\(s.lesson?.i ?? -1)"); s.lesson = nil
        s.saveStyle("Dark top"); #expect(s.styles.count == 1 && s.readStyles().count == 1); let style = s.styles[0].style; r.undoAll(); let was = try await r.file(.photo); await s.wear(style); #expect(light(try await r.file()[0.1, 0.05]) < light(was[0.1, 0.05]) - 60); r.undoAll()
        _ = await s.addFound("subject"); await s.settled(); s.result = .cutout
        let files = try [(300.0, 1), (600, 2)].map { x, i in let u = r.out.appending(path: "many\(i).png"); try drawn(900, 600, balls([(x, 300, 110)])).write(to: u); return u }
        await s.editMany(files); #expect(s.batch.over && s.batch.done == 2, "\(s.batch.note)"); s.panel = nil
        let made = try FileManager.default.contentsOfDirectory(atPath: r.out.path).filter { $0.hasPrefix("many") && !files.map(\.lastPathComponent).contains($0) }; #expect(made.count == 2, "\(made)")
        let first = Shot(px: try decode(r.saved(made.sorted()[0]), "a.png")); #expect(first[300 / 900, 0.5][3] > 230 && first[0.9, 0.5][3] < 20, "each photo gets its own subject"); s.styles = []; s.keepStyles()
    }
    @Test func keepsUnsavedWork() async throws {
        try await r.draw(900, 600, name: "kept.png", balls([(450, 300, 100)])); s.keeper.forgetNow(); r.set(\.brightness, 40); s.keepSoon(); for _ in 0..<100 where s.keeper.kept() == nil { try await Task.sleep(for: .milliseconds(50)) }; try #require(s.keeper.kept() != nil)
        let fresh = Studio(settings: UserDefaults(suiteName: r.out.lastPathComponent)!, folder: r.out.appending(path: "kept")); fresh.offerKept(); #expect(fresh.toast?.label != nil); fresh.toast?.action(); for _ in 0..<100 where fresh.photo == nil { try await Task.sleep(for: .milliseconds(50)) }; #expect(fresh.doc.masks[0].tone.brightness == 40 && fresh.dirty); s.keeper.forgetNow()
    }
    /// Older graphics chips keep masks in four bytes. The picture must be the same.
    @Test func masksLookTheSameOnOldGraphicsChips() throws {
        let gpu = GPU.shared, usual = gpu.thinMasks
        defer { gpu.thinMasks = usual }
        let bytes = (0..<61 * 47).map { UInt8($0 * 7 % 256) }
        let made = [true, false].map { thin in
            gpu.thinMasks = thin
            let m = gpu.mask(bytes, 61, 47), full = gpu.layer(61, 47), less = gpu.layer(20, 15)
            gpu.draw(m.texture, on: full); gpu.draw(m.texture, on: less, alpha: 0.7)
            return (gpu.read(m.texture, isMask: true), gpu.read(full), gpu.read(less), m.texture.pixelFormat)
        }
        #expect(made[0].3 != made[1].3)
        #expect(made[0].0 == bytes && made[1].0 == bytes)
        #expect(made[0].1 == made[1].1)
        #expect(zip(made[0].2, made[1].2).allSatisfy { abs(Int($0) - Int($1)) <= 1 })
    }
    @Test func readsUpdateNotes() {
        let list = Data(###"[{"tag_name":"v0.1.7","body":"## New\n- **Faster** masks","draft":false,"prerelease":false,"assets":[{"name":"PhotoMini-0.1.7-mac.zip","browser_download_url":"https://x.test/a.zip"},{"name":"latest-mac.yml","browser_download_url":"https://x.test/l.yml"}]},{"tag_name":"v0.1.10","body":"","draft":true,"prerelease":false,"assets":[]}]"###.utf8)
        #expect(readNews(list, now: "0.1.6")?.version == "0.1.7"); #expect(readNews(list, now: "0.1.6")?.zip != nil); #expect(readNews(list, now: "0.1.6")?.notes.first?.lines == ["Faster masks"]); #expect(readNews(list, now: "0.1.7") == nil); #expect(isNewer("0.1.10", than: "0.1.9"))
        #expect(checksum("files:\n  - url: a.zip\n    sha512: AAA==\n    size: 1\n  - url: b.zip\n    sha512: BBB==\n", "b.zip") == "BBB==")
    }
}
