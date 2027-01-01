// Draws masks, light, colours and backgrounds. The screen and the exported file both come through `compose`, so they match.
import AppKit
import PhotoCore

/// Compared to know whether a kept layer still fits. Objects stay alive in here, so none can be mistaken for a newer one.
enum Key: Equatable {
    case object(AnyObject), number(Double)
    static func == (a: Key, b: Key) -> Bool { switch (a, b) { case let (.object(x), .object(y)): x === y; case let (.number(x), .number(y)): x == y; default: false } }
}

@MainActor final class Renderer {
    let gpu = GPU.shared
    var photo: Photo, doc: Doc
    var comparing = false, live: Op?
    private var kept: [String: (key: [Key], layer: Layer)] = [:]
    private var extents: [ObjectIdentifier: (ops: [Op], bounds: Bounds?)] = [:]
    private var lens: (level: Level, m: Matrix, back: Matrix)?
    init(_ photo: Photo, _ doc: Doc) { self.photo = photo; self.doc = doc }

    var long: Double { max(photo.w, photo.h) }
    func unit(_ at: Camera) -> Double { long / 4000 * at.s }
    var frame: (w: Double, h: Double) { doc.level.frame(photo.w, photo.h) }
    var matrices: (m: Matrix, back: Matrix) {
        if lens?.level != doc.level { let m = doc.level.matrix(photo.w, photo.h); lens = (doc.level, m, m.inverse) }
        return (lens!.m, lens!.back)
    }
    var cropRect: Area { doc.crop ?? Area(0, 0, frame.w, frame.h) }
    var outSize: (w: Int, h: Int) { doc.size.map { ($0.w, $0.h) } ?? outputSize(cropRect, doc.longest) }
    var target: Int { doc.active > 0 ? doc.active : doc.masks.count > 1 && doc.masks.last!.ops.isEmpty ? doc.masks.count - 1 : doc.masks.count }
    var targetMask: Mask { target < doc.masks.count ? doc.masks[target] : Mask() }
    /// Cutouts and backgrounds use the selected mask, or the newest one that holds something. A layer that a style added on
    /// top, such as a sticker or fog, only counts when there is nothing else.
    var subject: Mask? {
        if live != nil && targetMask.layer == nil { return targetMask }
        let some = ([doc.masks[doc.active]] + doc.masks.reversed()).filter { !$0.ops.isEmpty }
        return some.first { $0.layer == nil } ?? some.first
    }
    var hasMask: Bool { doc.masks.contains { !$0.ops.isEmpty } }
    func forget() { kept = [:] }

    // ---------- Mask drawing ----------
    /// Draws one edit into a mask layer. `scale` says how large a photo pixel is, for blurs.
    func draw(_ op: Op, on c: Layer, _ at: Camera, scale: Double? = nil) {
        let scale = scale ?? at.s
        if op.kind == .patch {
            // Swaps the brushed part of the mask for its refined version.
            gpu.draw(op.hole!.texture, on: c, at: at.place(op.box), .cutOut)
            return gpu.draw(op.image!.texture, on: c, at: at.place(op.box), .plus)
        }
        if op.kind == .group || op.mode == .and {
            // Drawn on its own first, because keeping only the overlap needs the whole shape at once.
            let t = gpu.layer(c.w, c.h)
            if op.kind == .group { for o in op.ops { draw(o, on: t, at, scale: scale) } } else { draw(op.with { $0.mode = .add }, on: t, at, scale: scale) }
            return gpu.draw(edged(t, soften: op.soften, grow: op.grow, long / 4000 * scale), on: c, op.mode == .add ? .over : op.mode == .sub ? .cutOut : .keep)
        }
        let blend = op.mode == .sub ? Blend.cutOut : .over
        func paint(_ box: Area, blur: Double = 0, _ make: (CGContext) -> Void) {
            let pad = blur * 3 + 2, place = at.place(box)
            guard let (mask, where_) = gpu.raster(c, Area(place.x - pad, place.y - pad, place.w + pad * 2, place.h + pad * 2), at, make) else { return }
            if blur <= 0.3 { return gpu.draw(mask.texture, on: c, at: where_, blend, alpha: op.strength, blocks: true) }
            let t = gpu.layer(mask.w, mask.h)
            gpu.draw(mask.texture, on: t, .replace, blocks: true)
            gpu.draw(gpu.blurred(t, blur).texture, on: c, at: where_, blend, alpha: op.strength, blocks: true)
        }
        func shade(_ shader: String, _ a: Point, _ b: SIMD4<Float>) { var u = Uniforms(); u.a = SIMD4(Float(a.x), Float(a.y), 0, 0); u.b = b; gpu.run(shader, on: c.texture, blend, u, []) }
        switch op.kind {
        case .invert: gpu.fill(c, RGB(1, 1, 1), .invert)
        case .bitmap:
            guard let image = op.image else { return }
            let place = at.place(op.box)
            if !op.outside { return gpu.draw(image.texture, on: c, at: place, blend) }
            var u = Uniforms()
            u.a = SIMD4(Float(place.x), Float(place.y), 0, 0); u.b = SIMD4(Float(place.w), Float(place.h), 0, 0)
            gpu.run("outside", on: c.texture, blend, u, [image.texture])
        case .lamp: if let image = op.image { gpu.draw(image.texture, on: c, at: at.place(Area(0, 0, photo.w, photo.h)), blend) }
        case .stroke:
            let soft = op.r * op.soft * 0.5
            paint(hull(op.pts, pad: op.r), blur: soft * scale) { g in
                g.setLineCap(.round); g.setLineJoin(.round); g.setLineWidth(max(0.5, 2 * (op.r - soft)))
                g.move(to: op.pts[0].cg)
                for p in op.pts { g.addLine(to: p.cg) }
                g.strokePath()
            }
        case .path: paint(hull(op.pts)) { g in g.addLines(between: op.pts.map(\.cg)); g.fillPath() }
        case .shape: let b = box(op.a, op.b); paint(b) { g in if op.shape == "rect" { g.fill(b.cg) } else { g.fillEllipse(in: b.cg) } }
        case .text: let b = box(op.a, op.b); paint(b) { g in g.addPath(letters(op, b)); g.fillPath() }
        case .linear: let a = at.place(op.a), b = at.place(op.b); if a != b { shade("linear", a, SIMD4(Float(b.x), Float(b.y), 0, 0)) }
        case .radial: shade("radial", at.place(op.a), SIMD4(Float(max(1, abs(op.b.x - op.a.x)) * at.sx), Float(max(1, abs(op.b.y - op.a.y)) * at.sy), Float(min(0.98, 1 - op.soft)), 0))
        case .ray:
            let length = hypot(op.b.x - op.a.x, op.b.y - op.a.y), turn = atan2(op.b.y - op.a.y, op.b.x - op.a.x)
            if length < 1 { return }
            paint(hull([op.a, op.b], pad: length * 0.08), blur: length * 0.03 * scale) { g in
                g.translateBy(x: op.a.x, y: op.a.y); g.rotate(by: turn)
                g.addLines(between: [(0, -0.015), (1, -0.075), (1, 0.075), (0, 0.015)].map { CGPoint(x: $0.0 * length, y: $0.1 * length) })
                g.clip()
                let stops = stride(from: 0.0, through: 1, by: 0.125).map { $0 }, colours = stops.map { CGColor(gray: 1, alpha: 1 - $0 * $0 * (3 - 2 * $0)) }
                g.drawLinearGradient(CGGradient(colorsSpace: CGColorSpaceCreateDeviceGray(), colors: colours as CFArray, locations: stops.map { CGFloat($0) })!, start: .zero, end: CGPoint(x: length, y: 0), options: [])
            }
        case .find, .range, .patch, .group: break
        }
    }
    private func letters(_ op: Op, _ area: Area) -> CGPath {
        let lines = op.stacked ? op.text.filter { !$0.isWhitespace }.map(String.init) : [op.text], h = area.h / Double(max(1, lines.count)), all = CGMutablePath(), font = Fonts.make(200, weight: 900, width: op.stacked ? 100 : 125)
        for (i, text) in lines.enumerated() {
            let path = CGMutablePath(), line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
            for run in CTLineGetGlyphRuns(line) as! [CTRun] {
                let n = CTRunGetGlyphCount(run), used = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName] as! CTFont
                var glyphs = [CGGlyph](repeating: 0, count: n), places = [CGPoint](repeating: .zero, count: n)
                CTRunGetGlyphs(run, CFRange(), &glyphs); CTRunGetPositions(run, CFRange(), &places)
                for k in 0..<n { if let g = CTFontCreatePathForGlyph(used, glyphs[k], nil) { path.addPath(g, transform: CGAffineTransform(translationX: places[k].x, y: places[k].y)) } }
            }
            let b = path.boundingBoxOfPath
            if b.isNull || b.width <= 0 || b.height <= 0 { continue }
            // Stacked letters stretch to one width, like a poster. A line of text keeps its shape.
            var sx = area.w / b.width, sy = h * (op.stacked ? 0.95 : 1) / b.height
            if !op.stacked { sx = min(sx, sy); sy = sx }
            let x = area.x + (area.w - b.width * sx) / 2, y = area.y + h * Double(i) + (h - b.height * sy) / 2
            all.addPath(path, transform: CGAffineTransform(a: sx, b: 0, c: 0, d: -sy, tx: x - b.minX * sx, ty: y + b.maxY * sy))
        }
        return all
    }
    /// How solid a list of edits is on a square of n x n that covers the photo.
    func measure(_ ops: [Op], _ n: Int = LOGITS) -> [Float] {
        let c = gpu.layer(n, n), at = Camera(sx: Double(n) / photo.w, sy: Double(n) / photo.h)
        for op in ops { draw(op, on: c, at, scale: Double(n) / long) }
        return gpu.alpha(c)
    }

    /// A layer that is only painted again when something in `key` changed.
    private func cached(_ name: String, _ w: Int, _ h: Int, _ key: [Key], _ paint: (Layer) -> Void) -> Layer {
        if let k = kept[name], k.layer.w == w, k.layer.h == h, k.key == key { return k.layer }
        kept[name] = nil
        let c = gpu.layer(w, h)
        paint(c)
        kept[name] = (key, c)
        return c
    }
    private func numbers(_ at: Camera) -> [Key] { [.object(photo), .number(at.sx), .number(at.x), .number(at.y)] }
    /// One mask as seen through a camera, with its edge settings applied. `extra` is a stroke still being drawn.
    func maskLayer(_ w: Int, _ h: Int, _ at: Camera, _ m: Mask, _ extra: Op? = nil) -> Layer {
        // Exports share one place between masks, because each full-size one takes up to 260 MB.
        let name = w * h > 12_000_000 ? "mask" : "mask\(doc.masks.firstIndex { $0 === m } ?? -1)"
        var c = cached(name, w, h, numbers(at) + m.ops.flatMap(\.identity).map(Key.object)) { l in for op in m.ops { draw(op, on: l, at) } }
        if let extra { let a = gpu.layer(w, h); gpu.draw(c, on: a, .replace); draw(extra, on: a, at); c = a }
        return edged(c, soften: m.soften, grow: m.grow, unit(at))
    }
    private func edged(_ from: Layer, soften: Double, grow: Double, _ unit: Double) -> Layer {
        var l = from
        if grow != 0 { l = gpu.made("harden", [gpu.blurred(l, abs(grow) * unit).texture], a: SIMD4(grow > 0 ? -0.78 : -6.22, 0, 0, 0)) }
        if soften != 0 { l = gpu.blurred(l, soften * unit) }
        return l
    }

    // ---------- The photo ----------
    func drawPhoto(_ c: Layer, _ at: Camera, heals: Bool = true) {
        gpu.draw(photo.image.texture, on: c, at: at.place(Area(0, 0, photo.w, photo.h)), blocks: at.s >= 4)
        if heals { for p in doc.heals { gpu.draw(p.image.texture, on: c, at: at.place(p.box)) } }
    }
    /// The photo with the light, colour and pictures of every mask, in order.
    func graded(_ w: Int, _ h: Int, _ at: Camera, _ extra: Op?) -> Layer {
        var key = numbers(at) + doc.masks.flatMap { [$0] + $0.ops.flatMap(\.identity) }.map(Key.object) + doc.heals.map(Key.object)
        if extra != nil { key.append(.number(.nan)) } // never matches, so a moving stroke always repaints
        if comparing { return cached("original", w, h, numbers(at)) { drawPhoto($0, at, heals: false) } }
        return cached("graded", w, h, key) { c in
            drawPhoto(c, at)
            for (i, m) in doc.masks.enumerated() {
                let mine = i == target ? extra : nil
                if !m.hasLook || (i > 0 && m.ops.isEmpty && mine == nil) { continue }
                let mask = i > 0 ? maskLayer(w, h, at, m, mine) : solid(w, h), t = m.tone
                if t.changesColour || t.changesDetail {
                    // Negative sharpness is a blur that grows with the slider; positive compares against a fixed small blur.
                    let amount = t.sharpness / 100, soft = amount == 0 ? c : over(c, gpu.blurred(c, amount < 0 ? -amount * unit(at) * 24 : max(0.6, unit(at) * 2.5)))
                    let table = t.changesColour ? gpu.table(t) : gpu.table(Tone())
                    let middle = t.texture == 0 ? c : over(c, gpu.blurred(c, max(1, unit(at) * 8))), haze = t.dehaze == 0 ? nil : hazeOfPhoto()
                    let cell = max(1, long / 2500, 1 / at.s) // a grain is never finer than one pixel of the result
                    let done = gpu.made("grade", [c.texture, mask.texture, soft.texture, table, middle.texture, haze?.map.texture ?? c.texture],
                                        a: SIMD4(Float(amount > 0 ? amount * 1.8 : amount), t.changesColour ? 1 : 0, Float(GRID), Float(t.grain / 100 * 0.45)), b: SIMD4(1, Float(t.texture / 100 * (t.texture > 0 ? 1.6 : 0.9)), Float(t.dehaze / 100), 0),
                                        c: haze?.air ?? .one, d: SIMD4(Float(photo.w / cell), Float(photo.h / cell), 0, 0), colour: SIMD4(Float(at.x), Float(at.y), Float(photo.w * at.sx), Float(photo.h * at.sy)))
                    gpu.draw(done, on: c, .replace)
                }
                @MainActor func lay(_ l: Layer, _ alpha: Double = 1) { gpu.draw(mask, on: l, .keep); gpu.draw(l, on: c, alpha: alpha) }
                if t.blur != 0 { lay(over(c, gpu.blurred(c, t.blur * unit(at)))) }
                if t.bokeh != 0 { lensBlur(c, mask, t.bokeh * 1.3 * unit(at)) }
                if t.solid != 0 { let l = gpu.layer(w, h); gpu.fill(l, rgb(of: t.solidColour)); lay(l, t.solid / 100) }
                guard let picture = m.picture else { continue }
                // A sticker keeps its shape inside the box it was placed in. Any other picture covers the photo.
                let home = m.inBox ? m.ops.first { $0.kind == .shape } : nil, b = home.map { box($0.a, $0.b) } ?? Area(0, 0, photo.w, photo.h), pw = Double(picture.w), ph = Double(picture.h)
                let k = home == nil ? max(b.w / pw, b.h / ph) : min(b.w / pw, b.h / ph), p = gpu.layer(w, h)
                gpu.draw(picture.texture, on: p, at: at.place(Area(b.x + (b.w - pw * k) / 2, b.y + (b.h - ph * k) / 2, pw * k, ph * k)))
                gpu.draw(mask, on: p, .keep)
                let kind = Float(BLENDS.firstIndex(of: m.blend) ?? 0)
                gpu.draw(gpu.made("mingle", [c.texture, p.texture], a: SIMD4(kind, Float(m.pictureAmount / 100), 0, 0)), on: c, .replace)
            }
        }
    }
    /// Worked out from the original photo once, so haze looks the same at every zoom and in the exported file.
    private func hazeOfPhoto() -> (map: Picture, air: SIMD4<Float>) {
        if let have = photo.haze { return have }
        let k = min(1, 512 / long), l = gpu.layer(max(1, round(half: photo.w * k)), max(1, round(half: photo.h * k)))
        gpu.draw(photo.image.texture, on: l)
        let h = hazeOf(gpu.read(l), l.w, l.h), made = (gpu.mask(h.map, h.w, h.h), SIMD4(Float(h.air[0]), Float(h.air[1]), Float(h.air[2]), 0))
        photo.haze = made
        return made
    }
    private func solid(_ w: Int, _ h: Int) -> Layer { let l = gpu.layer(w, h); gpu.fill(l, RGB(1, 1, 1)); return l }
    /// Blurring fades out towards the borders, so the sharp picture stays underneath.
    private func over(_ under: Layer, _ top: Layer) -> Layer { let l = gpu.layer(under.w, under.h); gpu.draw(under, on: l, .replace); gpu.draw(top, on: l); return l }
    private func lensBlur(_ c: Layer, _ mask: Layer, _ radius: Double) {
        let k = min(1, 3072 / Double(max(c.w, c.h))), w = max(1, Int((Double(c.w) * k).rounded())), h = max(1, Int((Double(c.h) * k).rounded()))
        func small(_ from: Layer) -> Picture { let l = gpu.layer(w, h); gpu.draw(from.texture, on: l, .replace); return gpu.freeze(l) }
        let photo = small(c), area = small(mask), done = gpu.layer(w, h)
        var u = Uniforms()
        u.a.x = Float(radius * k)
        gpu.run("lens", on: done.texture, .replace, u, [photo.texture, area.texture])
        gpu.draw(done.texture, on: c)
    }

    // ---------- Results ----------
    /// Paints one kind of result, in photo pixels. `backdrop` has already drawn what lies behind a cutout.
    private func paint(_ c: Layer, _ at: Camera, _ result: Result, _ extra: Op?) {
        let w = c.w, h = c.h
        guard result != .photo, let m = subject else { return gpu.draw(graded(w, h, at, extra), on: c) }
        let mine = m === targetMask || (target >= doc.masks.count) ? extra : nil
        if result == .mask { return gpu.draw(maskLayer(w, h, at, m, mine), on: c) }
        let base = graded(w, h, at, extra), mask = withFront(m, w, h, at, mine)
        if result == .blur { gpu.draw(over(base, gpu.blurred(base, doc.back.amount * unit(at))), on: c) } else if doc.back.shadow != 0 { shade(c, at, m, mask) }
        let cut = gpu.layer(w, h)
        gpu.draw(base, on: cut, .replace)
        if doc.back.clean && m.ops.contains(where: { $0.image != nil || $0.kind == .group || $0.kind == .stroke }) { cleanEdges(cut, mask, base, unit(at)) }
        gpu.draw(mask, on: cut, .keep)
        gpu.draw(cut, on: c)
    }
    /// Stickers and text stay visible beside the subject when its background changes.
    private func withFront(_ m: Mask, _ w: Int, _ h: Int, _ at: Camera, _ extra: Op?) -> Layer {
        let own = maskLayer(w, h, at, m, extra), front = m.layer == nil ? doc.masks.filter { $0.layer == "front" && !$0.ops.isEmpty } : []
        if front.isEmpty { return own }
        let l = gpu.layer(w, h)
        gpu.draw(own, on: l, .replace)
        for f in front { gpu.draw(maskLayer(w, h, at, f), on: l) }
        return l
    }
    /// Half-clear edges and hairs still hold the old background's colour. This spreads the subject's own colour over them.
    private func cleanEdges(_ cut: Layer, _ mask: Layer, _ base: Layer, _ unit: Double) {
        let core = gpu.made("harden", [gpu.blurred(mask, max(0.6, unit * 2)).texture], a: SIMD4(-6.22, 0, 0, 0))
        gpu.draw(base, on: core, .within)
        var spread = gpu.layer(cut.w, cut.h)
        for r in [24.0, 8] { gpu.draw(gpu.blurred(core, max(1, unit * r)), on: spread); spread = gpu.made("stack", [spread.texture]) }
        gpu.draw(spread, on: cut)
        gpu.draw(core, on: cut)
    }
    /// A soft copy of the subject behind it, and a pool of shade where it meets the ground.
    private func shade(_ c: Layer, _ at: Camera, _ m: Mask, _ mask: Layer) {
        let u = unit(at), dark = doc.back.shadow / 100, dim = gpu.layer(c.w, c.h), turn = -(doc.level.angle + 90 * Double(doc.level.turn)) * .pi / 180
        gpu.draw(mask, on: dim, .replace)
        gpu.fill(dim, RGB(0, 0, 0), .within)
        gpu.draw(gpu.blurred(dim, u * 45).texture, on: c, at: Area(-sin(turn) * u * 40, cos(turn) * u * 40, Double(c.w), Double(c.h)), alpha: dark * 0.6)
        let id = ObjectIdentifier(m)
        if extents[id].map({ same($0.ops, m.ops) }) != true { extents[id] = (m.ops, bounds(measure(m.ops, 128).map { $0 - 0.5 }, 128)) }
        if let b = extents[id]!.bounds, b.y + b.h < 0.98, doc.level.turn == 0 {
            let x = (b.x + b.w / 2) * photo.w, y = (b.y + b.h) * photo.h, rx = b.w * photo.w * 0.46, ry = min(b.w * photo.w * 0.07, b.h * photo.h * 0.12), oval = Area(x - rx, y - ry, rx * 2, ry * 2), pad = u * 45, p = at.place(oval)
            if let (pool, place) = gpu.raster(c, Area(p.x - pad, p.y - pad, p.w + pad * 2, p.h + pad * 2), at, { $0.fillEllipse(in: oval.cg) }) {
                let l = gpu.layer(pool.w, pool.h)
                gpu.draw(pool.texture, on: l, .replace, blocks: true)
                gpu.fill(l, RGB(0, 0, 0), .within)
                gpu.draw(gpu.blurred(l, u * 14).texture, on: c, at: place, alpha: dark * 0.7)
            }
        }
    }
    /// What lies behind a cutout. Drawn upright, whatever the photo was turned to.
    private func backdrop(_ c: Layer, _ at: Camera, _ result: Result) {
        let r = at.place(cropRect)
        switch result {
        case .mask: gpu.fill(c, RGB(0, 0, 0))
        case .colour: gpu.fill(c, rgb(of: doc.back.colour))
        case .gradient:
            gpu.fill(c, rgb(of: doc.back.colour), at: Area(0, 0, Double(c.w), max(0, r.y) + 1))
            gpu.fill(c, rgb(of: doc.back.colour2), at: Area(0, r.bottom - 1, Double(c.w), max(0, Double(c.h) - r.bottom) + 1))
            var u = Uniforms()
            u.a = SIMD4(SIMD3<Float>(rgb(of: doc.back.colour)), 1); u.b = SIMD4(SIMD3<Float>(rgb(of: doc.back.colour2)), 1)
            gpu.run("vertical", on: c.texture, .over, u, [], at: Area(0, r.y, Double(c.w), r.h))
        case .picture:
            guard let p = doc.back.picture else { return }
            let k = max(r.w / Double(p.w), r.h / Double(p.h)), w = Double(p.w) * k, h = Double(p.h) * k
            gpu.draw(p.texture, on: c, at: Area(r.x + (r.w - w) / 2, r.y + (r.h - h) / 2, w, h))
        default: break
        }
    }
    /// `more` draws on top, in photo pixels. A straightened photo is painted flat first and then bent into its frame.
    func compose(_ c: Layer, _ at: Camera, _ result: Result, _ extra: Op? = nil, more: ((Layer, Camera) -> Void)? = nil) {
        backdrop(c, at, result)
        if doc.level.isFlat { paint(c, at, result, extra); more?(c, at); return }
        let (m, back) = matrices, F = frame, w = Double(c.w), h = Double(c.h)
        let left = max(0, -at.x / at.s), top = max(0, -at.y / at.s), right = min(F.w, (w - at.x) / at.s), bottom = min(F.h, (h - at.y) / at.s)
        if left >= right || top >= bottom { return }
        let seen = [Point(left, top), Point(right, top), Point(left, bottom), Point(right, bottom)].map(back.apply), xs = seen.map(\.x), ys = seen.map(\.y)
        let x = max(0, xs.min()!.rounded(.down) - 2), y = max(0, ys.min()!.rounded(.down) - 2), rw = min(photo.w, xs.max()!.rounded(.up) + 2) - x, rh = min(photo.h, ys.max()!.rounded(.up) + 2) - y
        if rw < 1 || rh < 1 { return }
        // Paint at the size of the part that the tilt enlarges the most, so nothing turns soft.
        let near = seen.map { p in let q = m.apply(p); return [(1.0, 0.0), (0.0, 1.0)].map { d in let o = m.apply(Point(p.x + d.0, p.y + d.1)); return hypot(o.x - q.x, o.y - q.y) }.max()! }.max()!
        let k = min(at.s * near, Double(MOST) / max(rw, rh)), flat = Camera(k, -(x * k).rounded(), -(y * k).rounded()), inner = gpu.layer(Int((rw * k).rounded(.up)), Int((rh * k).rounded(.up)))
        paint(inner, flat, result, extra)
        more?(inner, flat)
        let total = Matrix([k, 0, flat.x, 0, k, flat.y, 0, 0, 1]) * (back * Matrix([1 / at.s, 0, -at.x / at.s, 0, 1 / at.s, -at.y / at.s, 0, 0, 1])), r = total.m.map(Float.init)
        var u = Uniforms()
        u.colour = SIMD4(r[0], r[1], r[2], 0); u.a = SIMD4(r[3], r[4], r[5], 0); u.b = SIMD4(r[6], r[7], r[8], 0)
        gpu.run("bend", on: c.texture, .over, u, [inner.texture])
    }
    func tint(_ c: Layer, _ mask: Layer, _ film: RGB, _ alpha: Double, line: Double) {
        var u = Uniforms()
        u.colour = SIMD4(SIMD3<Float>(film), Float(alpha)); u.a.x = Float(line)
        gpu.run("film", on: c.texture, .over, u, [mask.texture])
    }
    /// Draws the finished picture at this size, on white when the file or film cannot be see-through.
    func still(_ w: Int, _ h: Int, _ result: Result, solid: Bool) -> Layer {
        let r = cropRect, c = gpu.layer(w, h), s = max(Double(w) / r.w, Double(h) / r.h)
        if solid { gpu.fill(c, RGB(1, 1, 1)) }
        compose(c, Camera(s, (Double(w) - r.w * s) / 2 - r.x * s, (Double(h) - r.h * s) / 2 - r.y * s), result)
        return c
    }
}
let BLENDS = ["source-over", "screen", "multiply", "overlay", "soft-light", "luminosity", "color"]
let BLEND_TITLES = [("screen", "Lighten"), ("source-over", "Replace"), ("multiply", "Darken"), ("overlay", "Overlay"), ("soft-light", "Soft light"), ("luminosity", "Light only"), ("color", "Colour only")]

extension Point { var cg: CGPoint { CGPoint(x: x, y: y) }; init(_ p: CGPoint) { self.init(p.x, p.y) } }
extension Area { var cg: CGRect { CGRect(x: x, y: y, width: w, height: h) } }
func box(_ a: Point, _ b: Point) -> Area { Area(min(a.x, b.x), min(a.y, b.y), abs(b.x - a.x), abs(b.y - a.y)) }
func hull(_ list: [Point], pad: Double = 0) -> Area { let x = list.map(\.x), y = list.map(\.y), l = x.min()! - pad, t = y.min()! - pad; return Area(l, t, x.max()! + pad - l, y.max()! + pad - t) }

/// The app's own typeface, at any weight from 100 to 900 and any width from 62 to 125.
enum Fonts {
    private static let base: CTFontDescriptor? = {
        guard let url = Assets.url("archivo", "woff2") else { return nil }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        return (CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor])?.first
    }()
    static func make(_ size: Double, weight: Double = 450, width: Double = 100) -> CTFont {
        guard let base else { return NSFont.systemFont(ofSize: size, weight: weight >= 800 ? .black : weight >= 650 ? .bold : .regular) }
        let axes = [0x77676874: weight, 0x77647468: width] as [Int: Double] // the names "wght" and "wdth" as numbers
        return CTFontCreateWithFontDescriptor(CTFontDescriptorCreateCopyWithAttributes(base, [kCTFontVariationAttribute: axes] as CFDictionary), size, nil)
    }
}
/// Files that travel with the app. When it runs straight from the build folder, they come from the repository.
enum Assets {
    static func url(_ name: String, _ ext: String) -> URL? {
        if let u = Bundle.main.url(forResource: name, withExtension: ext) { return u }
        #if DEBUG
        // Tests run without a bundle and read the repository instead. The path must never reach a released app.
        let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../..").standardizedFileURL
        let place = ["archivo": "node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2", "luts": "src/luts.\(ext)", "icon": "build/icon.svg"][name] ?? "mac/Models/\(name).\(ext)", u = repository.appending(path: place)
        if FileManager.default.fileExists(atPath: u.path) { return u }
        #endif
        return nil
    }
}
