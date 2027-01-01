// Make it best: finds what a photo needs, mends it in one step, and lets you switch every fix off.
import PhotoCore
import Vision

struct Fix: Identifiable { let id, name: String, mend: (Doc) -> Void; var on = true }
struct Best { let from: Doc; var made: Doc, fixes: [Fix] }

/// One quarter turn to the right, `n` times.
private func turned(_ p: Tile, _ n: Int) -> Tile {
    if n == 0 { return p }
    let w = p.h, h = p.w
    var out = [UInt8](repeating: 0, count: p.rgba.count)
    for y in 0..<h { for x in 0..<w { let to = (y * w + x) * 4, from = ((p.h - 1 - x) * p.w + y) * 4; for c in 0..<4 { out[to + c] = p.rgba[from + c] } } }
    return turned(Tile(rgba: out, w: w, h: h), n - 1)
}
/// How many quarter turns to the right make a photo upright, by the models that are part of macOS. 0 when they are not sure.
@Sendable func quarterTurns(_ p: Tile) -> Int {
    guard let image = try? cgImage(p.rgba, p.w, p.h) else { return 0 }
    var faces = [0.0, 0, 0, 0], scenes = faces
    for (i, way) in [CGImagePropertyOrientation.up, .right, .down, .left].enumerated() {
        let face = VNDetectFaceRectanglesRequest(), scene = VNClassifyImageRequest()
        // The Neural Engine is busy for a minute or two after an update, and would keep this waiting.
        for r in [face, scene] as [VNRequest] {
            for (stage, devices) in (try? r.supportedComputeStageDevices) ?? [:] { if let d = devices.first(where: { if case .cpu = $0 { true } else { false } }) { r.setComputeDevice(d, for: stage) } }
        }
        try? VNImageRequestHandler(cgImage: image, orientation: way).perform([face, scene])
        // Faces are found lying down too, so only those that stand count.
        faces[i] = (face.results ?? []).filter { abs($0.roll?.doubleValue ?? 0) < 0.8 }.map { Double($0.confidence) * $0.boundingBox.width }.max() ?? 0
        scenes[i] = (scene.results ?? []).reduce(0) { $0 + Double($1.confidence * $1.confidence) }
    }
    if let most = faces.max(), most > 0.05 { return faces.firstIndex(of: most)! }
    let order = scenes.sorted(by: >)
    return order[0] > 1.5 && order[0] > order[1] * 1.25 ? scenes.firstIndex(of: order[0])! : 0
}

extension Studio {
    /// The switches show only while the photo is as the button left it.
    var fixes: [Fix] { best?.made === doc ? best!.fixes : [] }

    func makeBest(turns find: @escaping @Sendable (Tile) -> Int = quarterTurns) async {
        guard let mine = photo else { return }
        let small = pixels(mine, 800), p = Tile(rgba: small.rgba, w: small.w, h: small.h)
        let (turns, angle, light) = await busy("Looking at the photo…") { await Task.detached { let n = find(p), up = turned(p, n); return (n, straighten(up.rgba, up.w, up.h), fixLight(p.rgba)) }.value }
        guard photo === mine, drag == nil, before == nil else { return }
        let again = best?.made === doc, from = again ? best!.from : doc
        func sliders(_ id: String, _ name: String, _ set: [Setting]) -> Fix? { set.isEmpty ? nil : Fix(id: id, name: name, mend: { d in d.masks[0] = d.masks[0].with { m in for s in set { m.tone[keyPath: s.key] = s.value } } }) }
        // A photo that you turned or straightened yourself keeps what you chose.
        let found = [
            from.level.isFlat && turns > 0 ? Fix(id: "turn", name: "Turned upright", mend: { d in
                var (w, h) = (mine.w, mine.h)
                for _ in 0..<turns { d.crop = d.crop.map { quarter($0, h) }; swap(&w, &h) }
                d.level.turn = turns; d.size = nil
            }) : nil,
            from.level.isFlat && angle != 0 ? Fix(id: "straight", name: "Straightened \(abs(angle).formatted())°", mend: { $0.level.angle = angle }) : nil,
            sliders("light", "Better light", light.light), sliders("haze", "Less haze", light.haze), sliders("cast", "Natural colours", light.cast),
        ].compactMap { $0 }
        if found.isEmpty { return say("This photo already looks good, so nothing changed.") }
        showPhoto()
        let made = from.with { d in found.forEach { $0.mend(d) } }
        if again { doc = made; refresh() } else { commit { d in found.forEach { $0.mend(d) } } }
        best = Best(from: from, made: doc, fixes: found)
    }
    func setFix(_ id: String, _ on: Bool) {
        guard var b = best, b.made === doc, let i = b.fixes.firstIndex(where: { $0.id == id }) else { return }
        b.fixes[i].on = on
        b.made = b.from.with { d in for f in b.fixes where f.on { f.mend(d) } }
        doc = b.made; best = b
        refresh()
    }
}
