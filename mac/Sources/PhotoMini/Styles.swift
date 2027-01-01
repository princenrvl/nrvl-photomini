// Quick styles, curves, ready sizes, mask ideas and lessons. Each one builds ordinary masks, so everything stays editable
// and one undo takes it back.
import AppKit
import PhotoCore

struct QuickStyle: Identifiable { let id, name, about: String }
let QUICK = [
    ("fade", "Colour fade", "Two linear masks with a film of colour"), ("light", "Light rays", "Darker scene, warm beams from the corner"), ("pop", "Subject pop", "Finds the subject, calms what is behind it"), ("double", "Double exposure", "Blends a second photo into the subject"),
    ("poster", "Poster letters", "Your photo inside big stacked letters"), ("behind", "Text behind", "Big words between the subject and the background"), ("sticker", "Sticker or logo", "Places a picture you can move, size and put behind"), ("depth", "Distance blur", "Blurs what is far away, like a fast lens"),
    ("bokeh", "Bokeh", "Soft discs of light behind the subjects"), ("match", "Match a photo", "Copies the colours and mood of a picture you like"), ("fog", "Fog", "Pale haze that grows with distance"), ("vignette", "Vignette", "Darker corners you can move and resize"),
].map { QuickStyle(id: $0.0, name: $0.1, about: $0.2) }

/// Every mask a photo offers, as a small picture.
struct Idea: Identifiable { let id: String, name: String; var picture: CGImage? = nil, op: Op? = nil, waiting = true }
private let IDEAS = [("subject", "Main subject"), ("subjects", "All subjects"), ("background", "Background"), ("sky", "Sky"), ("person", "Person"), ("face", "Face"), ("hair", "Hair"), ("skin", "Skin"), ("clothes", "Clothes"), ("light 0 0.33", "Shadows"), ("light 0.67 1", "Highlights"), ("depth 0.67 1", "Near"), ("depth 0 0.33", "Far")]

/// A crop after one quarter turn to the right of a picture that was `h` high.
func quarter(_ c: Area, _ h: Double) -> Area { Area(h - c.y - c.h, c.x, c.h, c.w) }

extension Studio {
    // ---------- Quick styles ----------
    private func theSubject(_ name: String = "subject") async throws -> Op { guard let s = try await findNamed(name, photo!) else { throw Trouble("no clear subject was found. Mask it yourself first, then use the sliders") }; return s }
    private func place(_ kind: Op.Kind, _ a: (Double, Double), _ b: (Double, Double)) -> Op { let r = cropRect; return styled(kind, Point(r.x + a.0 * r.w, r.y + a.1 * r.h), Point(r.x + b.0 * r.w, r.y + b.1 * r.h)) }
    private struct Recipe { var masks: [Mask], append = false, result = Result.photo, tool: Tool? = nil }
    private func recipe(_ name: String, _ picture: Picture?) async throws -> Recipe {
        guard let p = photo else { throw Trouble("there is no photo") }
        func mask(_ ops: [Op] = [], _ set: (inout Tone) -> Void = { _ in }) -> Mask { let m = Mask { $0.ops = ops }; set(&m.tone); return m }
        switch name {
        case "fade": return Recipe(masks: [mask { $0.brightness = -22; $0.contrast = 20; $0.saturation = -25 }, mask([place(.linear, (0.42, 0.02), (0.52, 0.4)), place(.linear, (0.6, 0.98), (0.5, 0.62))]) { $0.wash = 78; $0.washColour = "#c2203a" }])
        case "light": return Recipe(masks: [mask { $0.brightness = -50; $0.contrast = 20; $0.warmth = 10; $0.vibrance = 15 }, mask([(0.1, 0.62), (0.34, 0.95), (0.7, 1.05)].map { place(.ray, (1.02, -0.08), $0) }) { $0.brightness = 60; $0.warmth = 30; $0.wash = 62; $0.washColour = "#ffc676" }])
        case "pop": return Recipe(masks: [mask { $0.contrast = 14; $0.vibrance = 22 }, mask([try await theSubject("background")]) { $0.brightness = -42; $0.saturation = -70; $0.sharpness = -30 }])
        case "double":
            let m = mask([try await theSubject()]) { $0.saturation = -80; $0.contrast = 30; $0.brightness = -40 }
            m.picture = picture
            return Recipe(masks: [Mask(), m], result: .colour)
        case "poster":
            let letters = Double(max(1, text.filter { !$0.isWhitespace }.count)), r = cropRect, half = min(0.46, 0.92 / letters * 1.35 * r.h / r.w / 2)
            stacked = true
            return Recipe(masks: [mask { $0.contrast = 15; $0.vibrance = 20 }, mask([place(.text, (0.5 - half, 0.04), (0.5 + half, 0.96))])], result: .colour, tool: .text)
        // The ones below add a mask and keep what is already there.
        case "behind":
            let front = try await theSubject("subjects").with { $0.mode = .sub }
            stacked = false
            let m = mask([place(.text, (0.04, 0.08), (0.96, 0.5)), front]) { $0.solid = 100; $0.solidColour = "#ffffff" }
            m.layer = "front"
            return Recipe(masks: [m], append: true, tool: .text)
        case "sticker":
            guard let picture else { throw Trouble("no picture was chosen") }
            let r = cropRect, k = 0.4 * min(r.w / Double(picture.w), r.h / Double(picture.h)), w = Double(picture.w) * k / r.w / 2, h = Double(picture.h) * k / r.h / 2
            return Recipe(masks: [Mask { $0.layer = "front"; $0.picture = picture; $0.inBox = true; $0.blend = "source-over"; $0.ops = [self.place(.shape, (0.5 - w, 0.5 - h), (0.5 + w, 0.5 + h)).with { $0.shape = "rect" }] }], append: true, tool: .shape)
        case "depth": let m = mask([rangeOp(.depth, 0, try await focus(p), 0.05, p)]) { $0.blur = 30 }; m.layer = "effect"; return Recipe(masks: [m], append: true)
        case "bokeh":
            let far = rangeOp(.depth, 0, try await focus(p), 0.12, p), front = try? await findNamed("subjects", p), m = mask([far] + (front.map { [$0.with { $0.mode = .sub }] } ?? [])) { $0.bokeh = 45 }
            m.layer = "effect"
            return Recipe(masks: [m], append: true)
        case "fog": _ = try await depthOf(p); let m = mask([rangeOp(.depth, 0, 0.3, 0.3, p)]) { $0.solid = 80; $0.solidColour = "#dfe5ea" }; m.layer = "effect"; return Recipe(masks: [m], append: true)
        default: let m = mask([place(.radial, (0.5, 0.5), (1.12, 1.12)).with { $0.soft = 0.7 }, Op(.invert)]) { $0.brightness = -60 }; m.layer = "effect"; return Recipe(masks: [m], append: true)
        }
    }
    func pickStyle(_ name: String) {
        if let why = ["double": Purpose.double, "sticker": .sticker, "match": .match][name] { pickPicture(why) } else { Task { await applyStyle(name) } }
    }
    func applyStyle(_ name: String, _ picture: Picture? = nil) async {
        let mine = photo
        do {
            let s = try await busy("Building the style…") { try await self.recipe(name, picture) }
            guard photo === mine else { return }
            if !s.append || result == .overlay { result = s.result }
            if let t = s.tool { tool = t }
            let kept = doc.masks.enumerated().filter { $0.offset == 0 || !$0.element.ops.isEmpty || $0.element.hasLook }.map(\.element) // drops the empty mask that waits for a first click
            commit { $0.masks = (s.append ? kept : []) + s.masks; $0.active = s.append ? $0.masks.count - 1 : 1 }
        } catch { say("That style did not work here: \(error.localizedDescription).") }
    }

    // ---------- Sliders ----------
    func slide(_ change: (Mask) -> Void, film: Bool = false) { if !film { showPhoto() }; preview(edit(change)) }
    /// Typing or changing the feather restyles the last text or gradient drawn, so nothing has to be drawn again.
    func restyle(done: Bool) {
        if let kind = tool.kind, let i = active.ops.lastIndex(where: { $0.kind == kind }) {
            let fresh = active.ops[i].with { $0.soft = self.feather / 100; $0.text = self.text.isEmpty ? "TEXT" : self.text; $0.stacked = self.stacked }
            preview(edit { $0.ops[i] = fresh })
        }
        if done && before != nil { commit() }
    }
    // ---------- Light helpers ----------
    func setLight(_ change: (Mask) -> Void) { showPhoto(); commit(edit(change)) }
    func resetLight() { setLight { $0.tone = $0.tone.withPlainLight } }
    func copyLook() { copied = active.tone; say("Copied this look. Select another mask, then paste it.") }
    func pasteLook() { if photo != nil, let copied { setLight { $0.tone = copied } } }
    func autoLight() {
        guard let photo else { return }
        let i = doc.active, from = active.tone, cover = coverage
        guard let t = autoTone(tile(photo, .whole, LOGITS, LOGITS).rgba, from, weight: i > 0 ? { Double(cover[$0]) } : nil) else { return say("This mask is empty. Mark an area first.") }
        setLight { $0.tone = t }
    }
    func pickWhite() {
        guard photo != nil, mode == .mask else { return }
        picking.toggle(); hover = nil
        if picking { say("Click something in the photo that should be grey or white.") } else { toast = nil }
        showChip(); showCursor(); draw()
    }
    func takeWhite(_ p: Point) {
        picking = false; toast = nil; showCursor()
        guard let photo, p.x >= 0, p.y >= 0, p.x < photo.w, p.y < photo.h else { return }
        // An average of a few pixels, because one alone can be noise.
        let (px, w, h) = pixels(photo, 1024), x = min(w - 1, Int(p.x / photo.w * Double(w))), y = min(h - 1, Int(p.y / photo.h * Double(h)))
        var c = RGB(repeating: 0), n = 0.0
        for j in max(0, y - 2)...min(h - 1, y + 2) { for i in max(0, x - 2)...min(w - 1, x + 2) { let k = (j * w + i) * 4; c += RGB(Double(px[k]), Double(px[k + 1]), Double(px[k + 2])) / 255; n += 1 } }
        c /= n
        if c.max() < 0.06 { return say("That spot is too dark to tell. Pick a lighter grey or white.") }
        if c.min() > 0.985 { return say("That spot is pure white already. Pick something a little darker.") }
        let white = neutralise(doc.active > 0 ? Adjuster(doc.masks[0].tone)(c) : c) // a mask starts from what the whole photo looks like
        setLight { $0.tone.warmth = white.warmth; $0.tone.tint = white.tint }
    }
    /// The small graph above the sliders. It waits for a pause, so dragging stays smooth.
    func countSoon() {
        levelsTimer?.cancel()
        levelsTimer = Task { try? await Task.sleep(for: .milliseconds(150)); if !Task.isCancelled { countNow() } }
    }
    func countNow() {
        guard let photo, let renderer else { return }
        let o = renderer.outSize, s = fitted(Double(o.w), Double(o.h), 320)
        levels = countLevels(gpu.read(Renderer(photo, doc).still(s.w, s.h, .photo, solid: false)))
    }
    var curve: [Point] { active.tone.curves[channel] ?? [Point(0, 0), Point(1, 1)] }
    func setCurve(_ p: [Point], done: Bool) {
        let plain = p.count == 2 && p[0] == Point(0, 0) && p[1] == Point(1, 1)
        slide { $0.tone.curves[self.channel] = plain ? nil : p }
        if done { commit() }
    }
    func setMix(_ i: Int, _ v: Double) { slide { m in var x = m.tone.mixer[self.mix] ?? [0, 0, 0]; x[i] = v; m.tone.mixer[self.mix] = x.allSatisfy { $0 == 0 } ? nil : x } }

    // ---------- Filters as small pictures ----------
    func swatch(_ look: Look?) -> CGImage? {
        if let look { if let have = swatches[ObjectIdentifier(look)] { return have } } else if let plainSwatch { return plainSwatch }
        guard let photo else { return nil }
        let l = gpu.layer(132, 88), k = max(132 / photo.w, 88 / photo.h)
        gpu.draw(photo.image.texture, on: l, at: Area((132 - photo.w * k) / 2, (88 - photo.h * k) / 2, photo.w * k, photo.h * k))
        guard let look else { let made = try? cgImage(gpu.read(l), 132, 88); Task { plainSwatch = made }; return made }
        var t = Tone()
        t.look = look
        let full = gpu.layer(132, 88)
        gpu.fill(full, RGB(1, 1, 1))
        let made = try? cgImage(gpu.read(gpu.made("grade", [l.texture, full.texture, l.texture, gpu.table(t)], a: SIMD4(0, 1, Float(GRID), 0), b: SIMD4(1, 0, 0, 0))), 132, 88)
        Task { swatches[ObjectIdentifier(look)] = made }
        return made
    }

    // ---------- Mask ideas ----------
    private func ideaOf(_ id: String, _ p: Photo) async throws -> Op? {
        let w = id.split(separator: " ")
        guard w.count == 3 else { return try await findNamed(id, p) }
        let of = Range(rawValue: String(w[0]))!
        if of == .depth { _ = try await depthOf(p) }
        return rangeOp(of, Double(w[1])!, Double(w[2])!, 0.07, p)
    }
    /// Fills the ideas in one by one while their list is open.
    func showIdeas() async {
        guard let p = photo, let renderer else { return }
        let w = 208, h = 140, k = max(Double(w) / p.w, Double(h) / p.h), at = Camera(k, (Double(w) - p.w * k) / 2, (Double(h) - p.h * k) / 2), base = gpu.layer(w, h)
        gpu.draw(p.image.texture, on: base, at: at.place(Area(0, 0, p.w, p.h)))
        let plain = try? cgImage(gpu.read(base), w, h)
        ideas = IDEAS.map { Idea(id: $0.0, name: $0.1, picture: plain) }
        let open = { [self] in photo === p && popup == .find }
        for id in ideas.map(\.id).sorted(by: { $0.contains(" ") && !$1.contains(" ") }) {
            while open(), !id.contains(" "), ai == .loading || ai == .reading { try? await Task.sleep(for: .milliseconds(150)) }
            if !open() { return }
            let op = try? await ideaOf(id, p)
            guard open(), let i = ideas.firstIndex(where: { $0.id == id }) else { return }
            guard let op else { ideas.remove(at: i); continue }
            let c = gpu.layer(w, h), mask = gpu.layer(w, h)
            gpu.draw(base, on: c, .replace)
            renderer.draw(op, on: mask, at)
            renderer.tint(c, mask, theme.film, 0.7, line: 0)
            ideas[i].op = op; ideas[i].picture = try? cgImage(gpu.read(c), w, h); ideas[i].waiting = false
        }
    }
    func pointAt(_ idea: Idea?) { if let op = idea?.op { let f = Found(logits: [], score: 1, box: Bounds(x: 0, y: 0, w: 1, h: 1, area: 1)); f.op = op; hover = f } else { hover = nil }; draw() }
    func takeIdea(_ idea: Idea) async {
        popup = nil; hover = nil
        if !idea.id.contains(" ") { await addFound(idea.id); return }
        guard let p = photo else { return }
        do { if let op = try await busy("Measuring distance…", { try await self.ideaOf(idea.id, p) }), photo === p { addOps(op) } } catch { say(error.localizedDescription) }
    }

    // ---------- Ready sizes ----------
    /// The head from the top of the hair to the chin, and the whole person, in photo pixels.
    private func personIn(_ p: Photo) async throws -> (head: Area?, body: Area?) {
        let who = try await partsOf(p), r = who.region
        if !who.found { return (nil, nil) }
        func area(_ keys: [Int]) -> Area? { bounds(who.maps[0].indices.map { i in keys.reduce(0) { $0 + who.maps[$1][i] } - 0.5 }, who.size).map { Area((r.x + $0.x * r.w) * p.w, (r.y + $0.y * r.h) * p.h, $0.w * r.w * p.w, $0.h * r.h * p.h) } }
        let body = area([1, 2, 3, 4, 5])
        guard let face = area([3]) else { return (nil, body) }
        var top = face.y
        if let hair = area([1]), hair.y < face.bottom, hair.x < face.right, hair.right > face.x { top = min(top, hair.y) }
        return (Area(face.x, top, face.w, face.bottom - top), body)
    }
    /// Works out the crop for a ready size. `bend` maps photo pixels to the frame the crop lives in.
    func framed(_ size: ReadySize, _ p: Photo, _ F: (w: Double, h: Double), _ bend: (Point) -> Point) async throws -> (crop: Area, fits: Bool, found: Bool) {
        let who: (head: Area?, body: Area?) = (try? await personIn(p)) ?? (nil, nil), ratio = Double(size.w) / Double(size.h)
        if let share = size.head, let head = who.head { let f = frameHead(hull([Point(head.x, head.y), Point(head.right, head.y), Point(head.x, head.bottom), Point(head.right, head.bottom)].map(bend)), share, ratio, F.w, F.h); return (f.crop, f.fits, true) }
        let b = size.head != nil ? nil : who.head ?? who.body, centre = b.map { bend(Point($0.x + $0.w / 2, $0.y + $0.h / 2)) } ?? Point(F.w / 2, F.h / 2)
        return (cropAround(centre, ratio, F.w, F.h), true, b != nil)
    }
    func pickSize(_ id: String) async {
        guard let p = photo else { return }
        guard let size = readySize(id) else { return commit { $0.size = nil } }
        guard let (crop, fits, found) = try? await busy("Framing…", { try await self.framed(size, p, self.frame, self.toFrame) }), photo === p else { return }
        ratio = "free"; limit = size.max
        if size.head != nil { format = .jpeg; result = .photo }
        fitted = true
        commit { $0.crop = crop; $0.size = OutSize(id: id, w: size.w, h: size.h); $0.longest = nil }
        if size.head != nil && !found { say("No face was found, so fit the head inside the oval by hand.") } else if !fits { say("There is too little room around the head in this photo. Use one taken from farther away.") } else if crop.w < Double(size.w) * 0.7 { say("This part of the photo is only \(Int(crop.w)) × \(Int(crop.h)) px, so the result may look soft.") }
    }
    func setRatio(_ r: String) { ratio = r; let F = frame, shape = shapeOf(r); commit { $0.size = nil; if let shape { $0.crop = centredCrop(F.w, F.h, shape) } } }
    /// Turning and flipping act on what is on screen, so the crop moves along with the picture.
    func turn(_ n: Int) {
        let (w, h) = frame
        commit { d in d.level.turn = (d.level.turn + n) % 4; d.crop = d.crop.map { n == 1 ? quarter($0, h) : Area($0.y, w - $0.x - $0.w, $0.h, $0.w) }; d.size = nil }
    }
    func flip() { let w = frame.w; commit { d in d.level.flip.toggle(); d.level.angle = -d.level.angle; d.level.turn = (4 - d.level.turn) % 4; d.crop = d.crop.map { Area(w - $0.x - $0.w, $0.y, $0.w, $0.h) } } }
    func setSide(_ v: Int, wide: Bool) { let c = cropRect; if v >= 1 { commit { $0.size = nil; $0.longest = min(MOST, max(1, round(half: Double(v) * max(c.w, c.h) / (wide ? c.w : c.h)))) } } }
    func setLimit(_ v: Int?) { limit = v.flatMap { $0 >= 5 ? min(100_000, $0) : nil }; if limit != nil && fileFormat == .png { format = .jpeg }; refresh() }
}

// ---------- Lessons ----------
// Each step waits until it has been done on the photo that is open, then the next one shows.
struct Step { var text: String; var show: String?; var done: @MainActor (Studio, Mask, Mask) -> Bool }
struct Course: Identifiable { let id, name, end: String, steps: [Step] }
struct Lesson { var course: Course, i = 0, was: Mask; var step: Step? { i < course.steps.count ? course.steps[i] : nil } }
private func last(_ m: Mask, _ kind: Op.Kind) -> Op? { m.ops.last { $0.kind == kind } }
private func pick(_ tool: Tool) -> Step { Step(text: "Press \(tool.title) on the left.", show: "tool \(tool.rawValue)") { s, _, _ in s.tool == tool } }
private func slide(_ name: String, _ to: Double, _ why: String) -> Step {
    let key = SLIDERS.first { $0.name == name }!.key
    return Step(text: "Drag \(name) \(to < 0 ? "left" : "right"), past \(Int(to)). \(why)", show: name) { _, m, _ in to < 0 ? m.tone[keyPath: key] <= to : m.tone[keyPath: key] >= to }
}
let COURSES = [
    Course(id: "linear", name: "Linear: darken a sky", end: "A linear mask fades in one direction. Use it for skies, floors and window light.", steps: [
        pick(.linear), Step(text: "Drag from the top of the photo down to its middle. The effect is full where you start and gone where you stop.") { _, m, _ in last(m, .linear) != nil }, slide("Brightness", -30, "Only the top gets darker."),
        Step(text: "Drag the round handle in the middle to move the fade. The square ones turn and stretch it.") { _, m, was in last(m, .linear) !== last(was, .linear) }]),
    Course(id: "radial", name: "Radial: guide the eye", end: "A radial mask is a soft oval. Use it for faces, spotlights and dark corners.", steps: [
        pick(.radial), Step(text: "Press on the most important thing in the photo and drag outwards.") { _, m, _ in last(m, .radial) != nil }, slide("Brightness", -30, "The oval gets darker. That is the wrong way round, so one more step."),
        Step(text: "Press Invert. Now everything outside the oval is dark, and the eye goes to the middle.", show: "invert") { _, m, _ in last(m, .invert) != nil }]),
    Course(id: "smart", name: "Smart: colour one thing", end: "Smart masks follow the shape of a thing. Right-click changes how much it picks.", steps: [
        pick(.smart), Step(text: "Point at something. Film shows what a click would mask. Click it.") { _, m, _ in !m.ops.isEmpty }, slide("Saturation", 40, "Only that thing gets more colour."),
        Step(text: "Press Whole photo in the list on the right.", show: "whole photo") { s, _, _ in s.doc.active == 0 }, slide("Saturation", -40, "Everything else turns grey, and your subject stands out.")]),
    Course(id: "light", name: "Light: calm the bright parts", end: "Light and distance masks need no drawing. Distance works the same way, for near and far.", steps: [
        pick(.colour), Step(text: "Press Light at the bottom, so it picks by brightness.", show: "range light") { s, _, _ in s.range == .light }, Step(text: "Press Highlights. Every bright part is masked at once.", show: "band 2") { _, m, _ in m.ops.contains { $0.range?.of == .light } }, slide("Brightness", -30, "Bright parts get darker, the rest stays.")]),
    Course(id: "behind", name: "Behind: keep people in front", end: "This works for any mask: linear, radial, rays, text or stickers.", steps: [
        pick(.linear), Step(text: "Drag from the top to the bottom, straight over your subject.") { _, m, _ in last(m, .linear) != nil }, slide("Brightness", -40, "It darkens the subject too."),
        Step(text: "Press Behind subject. Everyone in front goes back to normal.", show: "behind") { _, m, _ in m.ops.contains { $0.mode == .sub } }]),
    Course(id: "lamp", name: "Light tool: move the light", end: "Add a new mask for a second light.", steps: [
        pick(.lamp), Step(text: "Press on the photo. A light goes on there, and near things catch more of it than far ones.") { _, m, _ in last(m, .lamp) != nil },
        Step(text: "Drag it to another place. The square handle sets how far it reaches.") { _, m, was in last(m, .lamp) !== last(was, .lamp) }, slide("Warmth", 40, "It turns into evening light.")]),
]
extension Studio {
    func startLesson(_ id: String) async {
        popup = nil
        if photo == nil { await practice() }
        guard photo != nil, let course = COURSES.first(where: { $0.id == id }) else { return }
        lesson = nil
        if mode != .mask { setMode(.mask) }
        tool = .move; result = .overlay; action = .add; range = .colour // so that every first step is a real one
        showCursor()
        if doc.active == 0 || !active.ops.isEmpty || active.hasLook { newMask() }
        lesson = Lesson(course: course, was: active)
        refresh()
    }
    func teach() { while let l = lesson, let step = l.step, before == nil, step.done(self, active, l.was) { lesson!.i += 1; lesson!.was = active } }
    /// A picture to practise on, for someone who has not opened a photo yet.
    func practice() async {
        guard let c = CGContext(data: nil, width: 1500, height: 1000, bitsPerComponent: 8, bytesPerRow: 0, space: SRGB, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return }
        c.translateBy(x: 0, y: 1000); c.scaleBy(x: 1, y: -1)
        func ink(_ hex: String, _ a: Double = 1) -> CGColor { let v = rgb(of: hex); return CGColor(srgbRed: v.x, green: v.y, blue: v.z, alpha: a) }
        func fade(_ y0: Double, _ y1: Double, _ stops: [String]) { c.drawLinearGradient(CGGradient(colorsSpace: SRGB, colors: stops.map { ink($0) } as CFArray, locations: nil)!, start: CGPoint(x: 0, y: y0), end: CGPoint(x: 0, y: y1), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]) }
        fade(0, 700, ["#5f9bd1", "#bcd9e8", "#f7e3c0"])
        c.setFillColor(ink("#fff6d8")); c.fillEllipse(in: CGRect(x: 1120, y: 420, width: 120, height: 120))
        for (y, tall, colour) in [(600.0, 90.0, "#8fa9b5"), (690, 70, "#6a8d7c"), (800, 50, "#3f6b45")] {
            c.saveGState()
            c.addLines(between: [CGPoint(x: 0, y: 1000)] + stride(from: 0.0, through: 1500, by: 10).map { CGPoint(x: $0, y: y - tall * sin($0 / 210 + y) * 0.6 - tall * 0.3 * sin($0 / 90)) } + [CGPoint(x: 1500, y: 1000)])
            c.clip(); fade(y - tall, y + 260, [colour, "#2f4f33"]); c.restoreGState()
        }
        c.saveGState()
        c.translateBy(x: 560, y: 380)
        c.move(to: CGPoint(x: -60, y: 210)); c.addCurve(to: CGPoint(x: 0, y: -230), control1: CGPoint(x: -260, y: 60), control2: CGPoint(x: -210, y: -230)); c.addCurve(to: CGPoint(x: 60, y: 210), control1: CGPoint(x: 210, y: -230), control2: CGPoint(x: 260, y: 60)); c.closePath(); c.clip()
        for (i, s) in ["#c8372d", "#f2c14e", "#c8372d", "#f2e8d5", "#c8372d", "#f2c14e", "#c8372d"].enumerated() { c.setFillColor(ink(s)); c.fill(CGRect(x: -230 + Double(i) * 66, y: -240, width: 67, height: 460)) }
        c.drawRadialGradient(CGGradient(colorsSpace: SRGB, colors: [ink("#ffffff", 0.33), ink("#000000", 0.47)] as CFArray, locations: nil)!, startCenter: CGPoint(x: 70, y: -90), startRadius: 30, endCenter: .zero, endRadius: 300, options: .drawsAfterEndLocation)
        c.restoreGState()
        c.setStrokeColor(ink("#4b3526")); c.setLineWidth(4)
        for s in [-1.0, 1] { c.move(to: CGPoint(x: 560 + s * 56, y: 588)); c.addLine(to: CGPoint(x: 560 + s * 34, y: 650)) }
        c.strokePath()
        c.setFillColor(ink("#7a5233")); c.fill(CGRect(x: 520, y: 650, width: 80, height: 54))
        let data = NSMutableData()
        guard let image = c.makeImage(), let to = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(to, image, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
        CGImageDestinationFinalize(to)
        await open(data as Data, "practice.jpg")
    }
}

extension Tone {
    /// The sliders of Light and colour back at their usual values. Curves, colour mixer and filter stay.
    var withPlainLight: Tone {
        var t = self
        let plain = Tone()
        for s in SLIDERS { t[keyPath: s.key] = plain[keyPath: s.key] }
        t.wash = plain.wash; t.washColour = plain.washColour; t.solid = plain.solid; t.solidColour = plain.solidColour
        return t
    }
    var isPlainLight: Bool { self == withPlainLight }
}
