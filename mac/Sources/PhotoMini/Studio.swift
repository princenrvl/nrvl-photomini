// The state of the app and everything a person can do with it. It knows nothing about windows, so tests drive it directly.
import AppKit
import Observation
import PhotoCore

struct Toast { var text: String, label: String?, action: () -> Void = {}; var stay: (() -> Void)? }
/// Something the pointer holds: a stroke, a handle, the crop frame, the photo itself.
struct Drag {
    var from = Point(0, 0), at = Point(0, 0), op: Op?, mode = Op.Mode.add, trail = false, moved = false, box: Area?
    var pan: Camera?, grip: String?, grab: Handle?, wipe = false
}
struct Handle { enum Part { case move, a, b }; var op: Op, i: Int, part: Part, p: Point }
struct Press { var shift = false, option = false, middle = false }

@MainActor @Observable final class Studio {
    enum AI { case loading, reading, ready, failed }
    enum Popup { case themes, more, styles, find, combine, history, lessons, devices, news }
    enum Panel: String, Identifiable { case moving, sheet, batch, cull; var id: String { rawValue } }

    @ObservationIgnored let gpu = GPU.shared
    @ObservationIgnored let brain = Brain()
    @ObservationIgnored let settings: UserDefaults
    @ObservationIgnored let keeper: Keeper

    // ---------- Choices ----------
    var theme: Theme
    var chip: Brain.Chip
    var mode = Mode.mask
    var tool = Tool.smart
    var reach = Reach.auto
    var shape = "rect"
    var action = Op.Mode.add
    var result = Result.overlay
    var ratio = "free"
    var format: Format?
    var limit: Int?
    var range = Range.colour
    var channel = "all"
    var mix = "red"
    var group = GROUPS[0]
    var brushSize = 22.0
    var softness = 30.0
    var strength = 100.0
    var feather = 70.0
    var text = "MORE"
    var stacked = true
    var tolerance = 28.0
    var everywhere = false
    var from = 0.0
    var to = 100.0
    var quality = 82.0
    var popup: Popup?
    var panel: Panel?

    // ---------- The photo and its edits ----------
    var photo: Photo?
    var doc = Doc() { didSet { renderer?.doc = doc } }
    var before: Doc?
    var past: [Doc] = []
    var future: [Doc] = [] // `before` holds the document while a slider or handle moves
    @ObservationIgnored var renderer: Renderer?
    var cam = Camera(1)
    @ObservationIgnored var fitted = true
    @ObservationIgnored var hover: Found?
    @ObservationIgnored var live: Op?
    @ObservationIgnored var drag: Drag?
    @ObservationIgnored var pointer: Point?
    @ObservationIgnored var coverage = [Float](repeating: 0, count: LOGITS * LOGITS)
    var cropDraft: Area?
    var comparing = false
    var wipe: Double? // `wipe` is where the before and after line stands, from 0 to 1
    @ObservationIgnored var encoded: Picture?
    @ObservationIgnored var spaceDown = false
    var best: Best?
    var picking = false // the next click tells what should be grey
    var copied: Tone?
    var levels: LevelCount?
    @ObservationIgnored var levelsTimer: Task<Void, Never>?

    // ---------- What the window shows ----------
    var ai = AI.loading
    var doing = ""
    var toast: Toast?
    var chipText: String?
    var weight = ""
    var looks = LOOKS
    var styles: [SavedStyle] = []
    var lesson: Lesson?
    var news: News?
    var dropping = false
    var swatches: [ObjectIdentifier: CGImage] = [:]
    var plainSwatch: CGImage?
    var ideas: [Idea] = []
    var progress: Double?
    var batch = Batch()
    var cull = Cull()
    var scene: Scene?
    var moveKind = "sway"
    var moveSeconds = 4.0
    var moveStrength = 45.0
    var sheet: CGImage?
    var sheetNote = ""
    var paper = PAPERS[0].id
    @ObservationIgnored var chipAt = Point(0, 0)
    @ObservationIgnored var viewSize = (w: 1240.0, h: 700.0)
    @ObservationIgnored var density = 2.0 // in pixels
    @ObservationIgnored var redraw: () -> Void = {}
    @ObservationIgnored var moveCursor: (NSCursor) -> Void = { $0.set() }
    @ObservationIgnored var reading = 0
    @ObservationIgnored var starting = 0
    @ObservationIgnored var finding: [String: Task<Void, Error>] = [:]
    @ObservationIgnored var opening = false
    @ObservationIgnored var closeUps: Task<Void, Never>?
    @ObservationIgnored var clicking: Task<Void, Never>?
    @ObservationIgnored var lookTask: Task<Void, Never>?
    @ObservationIgnored var next: Point?
    @ObservationIgnored var toastTimer: Task<Void, Never>?
    @ObservationIgnored var keepTimer: Task<Void, Never>?
    @ObservationIgnored var weighTimer: Task<Void, Never>?
    @ObservationIgnored var stopBatch = false
    @ObservationIgnored var stopFilming = false
    @ObservationIgnored var projectFile: URL?
    @ObservationIgnored var ask: Asker = Dialogs()

    init(settings: UserDefaults = .standard, folder: URL? = nil) {
        self.settings = settings
        keeper = Keeper(folder ?? URL.applicationSupportDirectory.appending(path: Bundle.main.bundleIdentifier ?? "com.nrvllabs.photomini.native"))
        let light = NSApp?.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua
        theme = Theme(rawValue: settings.string(forKey: "theme") ?? "") ?? (light ? .lightbox : .darkroom)
        chip = Brain.Chip(rawValue: settings.string(forKey: "chip") ?? "") ?? .auto
        if let index = Assets.url("luts", "json"), let bytes = Assets.url("luts", "bin"), let more = try? unpackLooks(index: Data(contentsOf: index), bytes: Data(contentsOf: bytes)) { looks += more }
        styles = readStyles()
    }

    // ---------- Shortcuts ----------
    var frame: (w: Double, h: Double) { renderer?.frame ?? (1, 1) }
    var cropRect: Area { renderer?.cropRect ?? .whole }
    var outSize: (w: Int, h: Int) { renderer?.outSize ?? (1, 1) }
    var active: Mask { doc.masks[doc.active] }
    /// New masking goes to the selected mask, or to a fresh one when the whole photo is selected.
    var target: Int { doc.active > 0 ? doc.active : doc.masks.count > 1 && doc.masks.last!.ops.isEmpty ? doc.masks.count - 1 : doc.masks.count }
    var targetMask: Mask { target < doc.masks.count ? doc.masks[target] : Mask() }
    var hasMask: Bool { doc.masks.contains { !$0.ops.isEmpty } }
    var dirty: Bool { photo.map { (!past.isEmpty || $0.recovered) && doc !== $0.exported } ?? false }
    func toFrame(_ p: Point) -> Point { doc.level.isFlat ? p : renderer!.matrices.m.apply(p) }
    func toPhoto(_ p: Point) -> Point { doc.level.isFlat ? p : renderer!.matrices.back.apply(p) }
    func toScreen(_ p: Point) -> Point { cam.place(toFrame(p)) }
    func maskName(_ i: Int) -> String { i == 0 ? "Whole photo" : "Mask \(i)" + (doc.masks[i].ops.lazy.compactMap(\.named).first.map { ", \($0)" } ?? "") }

    // ---------- Changing the document ----------
    func preview(_ set: (Doc) -> Void) { if before == nil { before = doc }; doc = doc.with(set); draw(); countSoon() }
    func commit(_ set: (Doc) -> Void = { _ in }) {
        let was = before ?? doc
        past.append(was)
        before = nil
        doc = doc.with(set)
        future = []
        refresh()
        if !same(was.masks, doc.masks) { explainEmpty() }
    }
    /// A change to the selected mask.
    func edit(_ set: (Mask) -> Void) -> (Doc) -> Void { let i = doc.active, m = doc.masks[i].with(set); return { $0.masks[i] = m } }
    func addOps(_ ops: Op...) {
        let i = target, m = targetMask.with { $0.ops += ops }
        commit { d in if i == d.masks.count { d.masks.append(m) } else { d.masks[i] = m }; d.active = i }
    }
    /// The first change of light or colour shows the photo itself instead of the film.
    func showPhoto() { if result == .overlay { result = .photo } }
    /// Light and filters on a mask without an area change nothing on screen, so say why and offer the likely wish.
    private func explainEmpty() {
        let m = active
        guard doc.active > 0, m.ops.isEmpty, m.hasLook else { return }
        say("This mask is empty, so nothing changes yet. Mark an area first.", "Use on whole photo") { [self] in
            guard active === m else { return }
            let i = doc.active, all = doc.masks[0].with { $0.tone = merged($0.tone, m.tone); if let p = m.picture { $0.picture = p; $0.pictureAmount = m.pictureAmount; $0.blend = m.blend } }
            commit { $0.masks[0] = all; $0.masks[i] = Mask(); $0.active = 0 }
        }
    }
    /// The first tone with every setting that the second one changed.
    private func merged(_ a: Tone, _ b: Tone) -> Tone {
        var t = a
        let plain = Tone()
        for key in SLIDERS.map(\.key) + [\.wash, \.solid, \.lookAmount] where b[keyPath: key] != plain[keyPath: key] { t[keyPath: key] = b[keyPath: key] }
        if b.washColour != plain.washColour { t.washColour = b.washColour }
        if b.solidColour != plain.solidColour { t.solidColour = b.solidColour }
        if !b.curves.isEmpty { t.curves = b.curves }
        if !b.mixer.isEmpty { t.mixer = b.mixer }
        if let l = b.look { t.look = l }
        return t
    }
    func select(_ i: Int) {
        guard doc.masks.indices.contains(i) else { return }
        let clean = photo?.exported === doc
        doc = doc.with { $0.active = i }
        if clean { photo?.exported = doc } // looking at another mask is not a change to save
        hover = nil
        refresh()
    }
    func newMask() {
        if let i = doc.masks.indices.dropFirst().first(where: { doc.masks[$0].ops.isEmpty && !doc.masks[$0].hasLook }) { select(i) } else { commit { $0.masks.append(Mask()); $0.active = $0.masks.count - 1 } }
    }
    func removeMask() { guard doc.active > 0 else { return }; commit { $0.masks.remove(at: $0.active); $0.active -= 1 } }
    func clearMask() { let i = target; guard i < doc.masks.count else { return }; let m = doc.masks[i].with { $0.ops = [] }; commit { $0.masks[i] = m } }
    func combine(_ other: Int, _ mode: Op.Mode) {
        guard doc.active > 0, doc.masks.indices.contains(other) else { return }
        let o = doc.masks[other]
        addOps(Op(.group, mode: mode) { $0.ops = o.ops; $0.soften = o.soften; $0.grow = o.grow })
    }

    private func step(_ from: ReferenceWritableKeyPath<Studio, [Doc]>, _ to: ReferenceWritableKeyPath<Studio, [Doc]>) {
        guard !self[keyPath: from].isEmpty, drag == nil else { return }
        self[keyPath: to].append(before ?? doc)
        before = nil
        doc = self[keyPath: from].removeLast()
        hover = nil
        refresh()
    }
    func undo() { step(\.past, \.future) }
    func redo() { step(\.future, \.past) }
    var steps: [Doc] { past + [before ?? doc] + future.reversed() }
    func jump(_ i: Int) {
        guard drag == nil, before == nil else { return }
        let all = steps
        past = Array(all[..<i]); doc = all[i]; future = all[(i + 1)...].reversed()
        hover = nil
        refresh()
    }

    /// Call after any change to the document or to what is shown.
    func refresh() {
        if dirty { keepSoon() } else if let photo { photo.kept = false; if photo.recovered { photo.recovered = false; keeper.forget() } }
        guard photo != nil, let renderer else { return }
        coverage = renderer.measure(targetMask.ops)
        if let band = active.ops.last(where: { $0.range?.of == range })?.range { from = band.from * 100; to = band.to * 100 }
        if lesson != nil { teach() }
        showChip()
        encoded = nil
        if mode == .compress { weighSoon() }
        countSoon()
        if fitted { fit() } else { draw() }
    }

    // ---------- Modes and tools ----------
    func setMode(_ m: Mode) { guard photo != nil else { return }; mode = m; picking = false; hover = nil; fitted = true; showCursor(); refresh() }
    func setTool(_ t: Tool) {
        guard mode == .mask, let photo else { return }
        tool = t; hover = nil; picking = false
        showCursor(); refresh()
        if t == .lamp && photo.depth == nil { Task { do { _ = try await busy("Measuring distance…") { try await self.depthOf(photo) } } catch { say(error.localizedDescription) } } } // ready before the first press
    }
    func setReach(_ r: Reach) { reach = r; hover = nil; refresh(); if let pointer { lookAt(pointer) } }
    func setResult(_ r: Result) { result = r; hover = nil; if r == .picture && doc.back.picture == nil { pickPicture(.back) }; refresh() }
    func setTheme(_ t: Theme) { theme = t; settings.set(t.rawValue, forKey: "theme"); draw() }
    func setChip(_ c: Brain.Chip) { chip = c; settings.set(c.rawValue, forKey: "chip"); Task { await startAI() } }

    // ---------- Words on screen ----------
    func busy<T>(_ text: String, _ work: () async throws -> T) async rethrows -> T { doing = text; defer { doing = "" }; return try await work() }
    func say(_ text: String) { say(text, nil) {} }
    func say(_ text: String, _ label: String?, _ action: @escaping () -> Void) {
        toast = Toast(text: text, label: label, action: action)
        toastTimer?.cancel()
        toastTimer = Task { try? await Task.sleep(for: .seconds(7)); if !Task.isCancelled { toast = nil } }
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested, userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }
    var hint: String {
        if photo == nil { return "" }
        if !doing.isEmpty { return doing }
        if mode == .mask && tool.finds {
            if ai == .loading { return "Getting smart masking ready. The other tools work now." }
            if ai == .reading { return "Reading the photo…" }
            if ai == .failed { return "Smart masking could not start. The other tools still work." }
        }
        return switch mode { case .mask: tool.hint; case .crop: "Drag the frame or its handles. You can change it later."; case .resize: "Sets the size of the exported file."; case .compress: "The photo above shows the real compressed result." }
    }
    var chipInfo: String { switch ai { case .loading: "Starting masking…"; case .failed: "Smart masking unavailable"; default: "Masking on \(running == .gpu && !preparing ? "GPU, \(gpu.name)" : running.rawValue.uppercased())\(preparing ? ", NPU getting ready" : "")" } }
    var running = Brain.Chip.gpu
    var preparing = false
    func showChip(_ press: Press = Press()) {
        let shown = mode == .mask && pointer != nil && drag == nil && (tool.finds ? hover != nil || ai != .ready : tool == .colour)
        guard shown else { if chipText != nil { chipText = nil }; return }
        let text: String
        if tool.finds && ai != .ready { text = ai == .failed ? "Use another tool" : "One moment…" } else if tool == .erase { text = "Erase" } else {
            let word = tool == .colour ? [" colour", " this light", " this distance"][Range.allCases.firstIndex(of: range)!] : hover?.named.map { " \($0)" } ?? [.part: " part", .object: " object", .background: " background"][reach] ?? ""
            text = (press.option || hover?.removing == true || (tool == .colour && action == .sub) ? "Remove" : "Add") + word
        }
        if chipText != text { chipText = text }
    }

    // ---------- Masking brain ----------
    func startAI() async {
        starting += 1
        let ticket = starting // choosing another chip meanwhile makes this run stop
        ai = .loading; preparing = false
        for c in chip == .cpu ? [Brain.Chip.cpu] : [.gpu, .cpu] {
            do {
                try await brain.load(c)
                if ticket != starting { return }
                running = c
                if c == .cpu && chip != .cpu { say("This Mac could not run masking on the GPU, so it uses the CPU.") }
                ai = .ready
                if chip == .auto ? Brain.prefersNPU : chip == .npu && Brain.hasNPU { preparing = true; Task { await moveToNPU(ticket) } }
                return await readPhoto()
            } catch { print("\(c.rawValue) unavailable: \(error.localizedDescription)"); if ticket != starting { return } }
        }
        ai = .failed
    }
    /// Masking starts on the graphics chip at once and moves to the NPU when that is ready.
    private func moveToNPU(_ ticket: Int) async {
        do { try await brain.moveToNPU { self.starting == ticket } } catch {
            print("npu unavailable: \(error.localizedDescription)")
            if ticket == starting && chip == .npu { say("This Mac could not run masking on the NPU, so it uses the \(running.rawValue.uppercased()).") }
        }
        guard ticket == starting else { return }
        preparing = false
        running = await brain.chip
    }
    func readPhoto() async {
        guard let mine = photo, ai != .loading, ai != .failed else { return }
        reading += 1
        let ticket = reading
        ai = .reading
        do { try await brain.look(tile(mine, .whole, 1024, 1024, grey: true)) } catch { if ticket == reading { ai = .failed; say("Smart masking stopped: \(error.localizedDescription)") }; return }
        let used = await brain.chip
        guard ticket == reading else { return }
        running = used
        ai = .ready
        showChip()
        if let pointer { lookAt(pointer) }
    }
    func lookAt(_ p: Point) {
        guard mode == .mask, drag == nil, photo != nil else { return }
        if tool == .colour { return lookAtColour(p) }
        guard tool.finds, ai == .ready else { return }
        if lookTask != nil { next = p; return }
        lookTask = Task { var at: Point? = p; while let q = at { await look(q); at = next; next = nil }; lookTask = nil }
    }
    private func look(_ p: Point) async {
        guard let photo, mode == .mask, drag == nil, tool.finds else { return }
        let ticket = reading, tool = tool, reach = reach, q = Point(p.x / photo.w, p.y / photo.h)
        do {
            let m = tool == .smart && reach == .named ? try await namedAt(q, photo) : try await findAt(q, entire: tool == .erase ? true : nil)
            guard ticket == reading, reach == self.reach, pointer != nil, self.tool == tool, drag == nil else { return }
            if let m {
                m.prompt.points = [q]
                if m.op == nil { m.op = quickOp(m, photo, outside: tool == .smart && reach == .background); m.removing = tool == .smart && covered(m.logits) > 0.6 }
            }
            hover = m
            showChip(); draw()
        } catch { print("Looking failed: \(error.localizedDescription)") }
    }
    private func lookAtColour(_ p: Point) {
        guard let photo else { return }
        if range == .depth && photo.depth == nil {
            if finding["wait"] != nil { return }
            finding["wait"] = Task { defer { finding["wait"] = nil }; do { _ = try await busy("Measuring distance…") { try await self.depthOf(photo) } } catch { say(error.localizedDescription) } }
            return
        }
        let f = Found(logits: [], score: 1, box: Bounds(x: 0, y: 0, w: 1, h: 1, area: 1))
        f.op = range == .colour ? colourOp(p, photo, fine: false) : rangeAt(p, photo, coarse: true)
        hover = f
        showChip(); draw()
    }
    func takeSmart(_ found: Found, _ mode: Op.Mode) {
        let mine = photo!, op = found.op!.with { $0.mode = mode }
        hover = nil
        addOps(op)
        if let pointer { lookAt(pointer) }
        if found.named == nil { later { await self.sharpen(op, found, mine) } }
    }
    /// Work that an export must wait for, one after the other.
    func later(_ work: @escaping () async -> Void) { let last = closeUps; closeUps = Task { await last?.value; await work() } }
    func settled() async { await clicking?.value; await lookTask?.value; await closeUps?.value }
    @discardableResult func addFound(_ name: String, _ mode: Op.Mode = .add) async -> Bool {
        guard let mine = photo else { return false }
        do {
            let op = try await busy("Looking for \(["subject": "the main subject", "subjects": "every subject"][name] ?? name)…") { try await self.findNamed(name, mine) }
            guard photo === mine else { return false }
            guard let op else { say("No \(name) found in this photo."); return false }
            addOps(op.with { $0.mode = mode })
            return true
        } catch { say(error.localizedDescription); return false }
    }
    func addBand(_ from: Double, _ to: Double) async {
        guard let mine = photo else { return }
        let of = range, mode = action
        do { if of == .depth { _ = try await busy("Measuring distance…") { try await self.depthOf(mine) } } } catch { return say(error.localizedDescription) }
        if photo === mine { addOps(rangeOp(of, from, to, 0.07, mine).with { $0.mode = mode }) }
    }
    /// The From and to sliders move the last band of this kind, or make the first one.
    func slideBand(done: Bool) {
        guard let photo else { return }
        let low = min(from, to) / 100, high = max(from, to) / 100, i = active.ops.lastIndex { $0.range?.of == range }
        if let i, range != .depth || photo.depth != nil {
            let o = active.ops[i], fresh = rangeOp(range, low, high, o.range!.soft, photo).with { $0.mode = o.mode }
            let keep = (from, to)
            preview(edit { $0.ops[i] = fresh })
            if done { commit() }
            (from, to) = keep
        } else if done { Task { await addBand(low, high) } }
    }

    // ---------- Hair, healing and erasing ----------
    private struct Around { var x, y, w, h, k: Double; var at: Camera { Camera(k, -x * k, -y * k) }; var size: (w: Int, h: Int) { (max(1, round(half: w * k)), max(1, round(half: h * k))) }; var area: Area { Area(x, y, w, h) } }
    /// The part of the photo around some points, small enough to work on quickly.
    private func around(_ pts: [Point], _ pad: Double, _ p: Photo) -> Around? {
        let b = hull(pts, pad: pad), x = max(0, b.x.rounded(.down)), y = max(0, b.y.rounded(.down)), w = min(p.w, b.right.rounded(.up)) - x, h = min(p.h, b.bottom.rounded(.up)) - y
        return w > 1 && h > 1 ? Around(x: x, y: y, w: w, h: h, k: min(1, Double(PROXY) / max(w, h))) : nil
    }
    private func area(_ a: Around, _ paint: (Layer) -> Void) -> Layer { let l = gpu.layer(a.size.w, a.size.h); paint(l); return l }
    func refineEdges(_ stroke: Op) async {
        guard let mine = photo, let renderer else { return }
        let i = target
        guard !targetMask.ops.isEmpty else { return say("Mask the subject first, then brush over its hair or soft edge.") }
        guard i < doc.masks.count, let a = around(stroke.pts, stroke.r * 2.5 + 24, mine) else { return }
        let m = doc.masks[i], (w, h) = a.size
        let brushed = gpu.alpha(area(a) { renderer.draw(stroke, on: $0, a.at) }), alpha = gpu.alpha(area(a) { for op in m.ops { renderer.draw(op, on: $0, a.at) } }), px = gpu.read(area(a) { renderer.drawPhoto($0, a.at) })
        do {
            let (fresh, hole) = try await busy("Refining the edge…") { try await away { let t = matte(px, alpha, brushed, w, h); return (zip(t, brushed).map { $0 * $1 }, brushed) } }
            guard photo === mine, i < doc.masks.count, same(doc.masks[i].ops, m.ops) else { return }
            let patch = Op(.patch) { $0.image = self.gpu.mask(fresh, w, h); $0.hole = self.gpu.mask(hole, w, h); $0.box = a.area }, next = doc.masks[i].with { $0.ops.append(patch) }
            commit { $0.masks[i] = next; $0.active = i }
        } catch { say("Could not refine this edge: \(error.localizedDescription)") }
    }
    func healSpot(_ stroke: Op) async {
        guard let mine = photo, let renderer, let a = around(stroke.pts, stroke.r * 9, mine) else { return }
        let px = gpu.read(area(a) { renderer.drawPhoto($0, a.at) }), pts = stroke.pts.map { Point(($0.x - a.x) * a.k, ($0.y - a.y) * a.k) }, r = max(1, stroke.r * a.k), (w, h) = a.size
        do {
            let done = try await busy("Healing…") { try await away { () -> [UInt8]? in var c = px; guard let hole = healStroke(&c, w, h, pts, r) else { return nil }
                // The patch fades over a pixel or two, so no outline shows.
                return faded(c, zip(boxBlur(hole.map { $0 ? 1 : 0 }, w, h, 1), hole).map { $1 ? min(1, $0 * 1.6 - 0.2) : 0 }) } }
            guard photo === mine else { return }
            guard let done else { return say("There is not enough clean photo around this spot. Use a smaller brush.") }
            commit { $0.heals.append(Heal(self.gpu.picture(done, w, h), a.area)) }
        } catch { say("Could not heal this spot: \(error.localizedDescription)") }
    }
    /// Takes away whatever `ops` cover and fills the place with what is around it.
    func erase(_ ops: [Op]) async {
        guard let mine = photo, let renderer else { return }
        guard let b = bounds(renderer.measure(ops).map { $0 - 20 / 255 }, LOGITS) else { return say("There is nothing marked to erase.") }
        let long = max(b.w * mine.w, b.h * mine.h)
        guard let a = around([Point(b.x * mine.w, b.y * mine.h), Point((b.x + b.w) * mine.w, (b.y + b.h) * mine.h)], long * 0.9 + 40, mine) else { return }
        let px = gpu.read(area(a) { renderer.drawPhoto($0, a.at) }), alpha = gpu.alpha(area(a) { for op in ops { renderer.draw(op, on: $0, a.at) } }), (w, h) = a.size, spread = round(half: min(14, 2 + long * a.k * 0.015))
        do {
            let done = try await busy("Erasing…") { try await away { () -> [UInt8]? in var c = px; let hole = grown(alpha.map { $0 > 0.08 }, w, h, spread); guard fillHole(&c, hole, w, h) else { return nil }
                return faded(c, zip(boxBlur(grown(hole, w, h, 2).map { $0 ? 1 : 0 }, w, h, 2), hole).map { $1 ? 1 : $0 }) } }
            guard photo === mine else { return }
            guard let done else { return say("This fills too much of the photo, so there is nothing left to cover it with.") }
            if result == .mask { result = .photo }
            commit { $0.heals.append(Heal(self.gpu.picture(done, w, h), a.area, object: true)) }
        } catch { say("Could not erase this: \(error.localizedDescription)") }
    }
    private func eraseFound(_ found: Found) async {
        guard let mine = photo else { return }
        let op = found.op!.with { $0.mode = .add }
        hover = nil
        draw()
        await busy("Erasing…") { await self.sharpen(op, found, mine) }
        if photo === mine { await erase([op]) }
    }
    func eraseMask() { let m = active; if !m.ops.isEmpty { later { await self.erase([Op(.group) { $0.ops = m.ops; $0.soften = m.soften; $0.grow = m.grow }]) } } }

    // ---------- Movable light ----------
    /// The light floats just in front of whatever it is over, so near things catch more of it than far ones.
    func lampOp(_ a: Point, _ b: Point, fine: Bool, _ p: Photo) -> Op {
        let near = p.depth!, long = max(p.w, p.h), k = (fine ? 1600 : 420) / long, w = max(1, round(half: p.w * k)), h = max(1, round(half: p.h * k)), n = near.size
        func at(_ v: Double, _ size: Double) -> Int { min(n - 1, max(0, Int((v / size * Double(n)).rounded(.down)))) }
        let z = Double(near.map[at(a.y, p.h) * n + at(a.x, p.w)])
        let light = lampLight(map: near.map, size: n, values: near.values, vw: near.w, vh: near.h, Lamp(x: a.x / p.w, y: a.y / p.h, z: z, r: hypot(b.x - a.x, b.y - a.y) / long), w, h)
        return Op(.lamp) { $0.a = a; $0.b = b; $0.near = z; $0.image = self.gpu.mask(light, w, h) }
    }
    private func finishLamp() {
        guard let photo, let i = active.ops.firstIndex(where: { $0.kind == .lamp }) else { return }
        let o = active.ops[i], fine = lampOp(o.a, o.b, fine: true, photo)
        commit(edit { $0.ops[i] = fine })
    }
    private func placeLamp(_ p: Point) async {
        guard let mine = photo else { return }
        do { if mine.depth == nil { _ = try await busy("Measuring distance…") { try await self.depthOf(mine) } } } catch { return say(error.localizedDescription) }
        guard photo === mine, tool == .lamp else { return }
        showPhoto()
        if let i = active.ops.firstIndex(where: { $0.kind == .lamp }) {
            let o = active.ops[i], moved = lampOp(p, Point(p.x + o.b.x - o.a.x, p.y + o.b.y - o.a.y), fine: false, mine)
            preview(edit { $0.ops[i] = moved })
        } else {
            let m = Mask { $0.tone.brightness = 65; $0.tone.warmth = 18; $0.ops = [self.lampOp(p, Point(p.x + max(mine.w, mine.h) * 0.22, p.y), fine: false, mine)] }, k = target
            preview { d in if k == d.masks.count || !d.masks[k].ops.isEmpty { d.masks.append(m); d.active = d.masks.count - 1 } else { d.masks[k] = m; d.active = k } }
        }
        if held { drag = Drag(from: p, grab: handles().first { $0.part == .move }) } else { finishLamp() }
    }
    @ObservationIgnored private var held = false

    // ---------- Pointer. Positions arrive in screen pixels. ----------
    func framePoint(_ s: Point) -> Point { Point((s.x - cam.x) / cam.s, (s.y - cam.y) / cam.s) }
    func photoPoint(_ s: Point) -> Point { toPhoto(framePoint(s)) }
    var brushRadius: Double { let v = brushSize / 100; return v * v * max(photo!.w, photo!.h) * 0.25 + 1 }
    private func evenly(_ a: Point, _ b: Point) -> Point { let m = max(abs(b.x - a.x), abs(b.y - a.y)); return Point(a.x + (b.x < a.x ? -m : m), a.y + (b.y < a.y ? -m : m)) }
    func styled(_ kind: Op.Kind, _ a: Point, _ b: Point, _ mode: Op.Mode = .add) -> Op {
        Op(kind, mode: mode) { $0.shape = self.shape; $0.soft = self.feather / 100; $0.text = self.text.isEmpty ? "TEXT" : self.text; $0.stacked = self.stacked; $0.a = a; $0.b = b }
    }
    func handles() -> [Handle] {
        guard mode == .mask, let kind = tool.kind else { return [] }
        let round = kind == .radial || kind == .lamp // point a is the centre
        return active.ops.enumerated().filter { $0.element.kind == kind }.flatMap { i, op in
            [Handle(op: op, i: i, part: .move, p: round ? op.a : Point((op.a.x + op.b.x) / 2, (op.a.y + op.b.y) / 2))] + (round ? [] : [Handle(op: op, i: i, part: .a, p: op.a)]) + [Handle(op: op, i: i, part: .b, p: op.b)]
        }
    }
    private func handleAt(_ s: Point) -> Handle? {
        func far(_ h: Handle) -> Double { let p = toScreen(h.p); return hypot(p.x - s.x, p.y - s.y) }
        return handles().filter { far($0) < 14 * density }.min { far($0) < far($1) }
    }
    private func moveHandle(_ h: Handle, _ dx: Double, _ dy: Double) {
        let a = h.part == .b ? h.op.a : Point(h.op.a.x + dx, h.op.a.y + dy), b = h.part == .a ? h.op.b : Point(h.op.b.x + dx, h.op.b.y + dy)
        let moved = h.op.kind == .lamp ? lampOp(a, b, fine: false, photo!) : h.op.with { $0.a = a; $0.b = b }
        guard active.ops.indices.contains(h.i) else { return }
        preview(edit { $0.ops[h.i] = moved })
    }
    private func gripAt(_ p: Point) -> String {
        let c = cropRect, near = 14 * density / cam.s
        guard p.x > c.x - near, p.x < c.right + near, p.y > c.y - near, p.y < c.bottom + near else { return "" }
        let g = (abs(p.y - c.y) < near ? "n" : abs(p.y - c.bottom) < near ? "s" : "") + (abs(p.x - c.x) < near ? "w" : abs(p.x - c.right) < near ? "e" : "")
        return g.isEmpty ? "move" : g
    }
    func shapeOf(_ ratio: String) -> Double? { if ratio == "free" { return nil }; if ratio == "original" { return frame.w / frame.h }; let p = ratio.split(separator: ":").compactMap { Double($0) }; return p[0] / p[1] }
    var ratioValue: Double? { doc.size.map { Double($0.w) / Double($0.h) } ?? shapeOf(ratio) }
    /// Dragging moves the photo with the Move tool, and wherever there is nothing else to drag.
    var pans: Bool { spaceDown || !picking && (mode == .mask ? tool == .move : mode != .crop) }
    func showCursor() { moveCursor(drag?.pan != nil ? .closedHand : photo == nil ? .arrow : pans ? .openHand : mode == .mask ? .crosshair : .arrow) }
    private func onWipe(_ s: Point) -> Bool { guard let wipe, mode != .crop else { return false }; let r = cropRect; return abs(s.x - cam.x - (r.x + r.w * wipe) * cam.s) < 16 * density }

    func pointerDown(_ s: Point, _ press: Press = Press()) {
        chipAt = s
        guard photo != nil else { return }
        let p = mode == .crop ? framePoint(s) : photoPoint(s), sub = press.option || (action == .sub && tool != .smart), mode: Op.Mode = sub ? .sub : action == .and && tool != .smart ? .and : .add
        if !press.middle && !spaceDown && onWipe(s) { drag = Drag(wipe: true); return }
        if press.middle || pans { drag = Drag(at: s, pan: cam); return showCursor() }
        if self.mode == .crop { let g = gripAt(p); if !g.isEmpty { drag = Drag(from: p, grip: g) }; return }
        guard self.mode == .mask else { return }
        if picking { return takeWhite(p) }
        if let grab = handleAt(s) { drag = Drag(from: p, grab: grab); return }
        if tool == .lamp { held = true; clicking = Task { await placeLamp(p) }; return }
        var d = Drag(from: p, at: s, mode: mode)
        let r = brushRadius
        switch tool {
        case .brush: d.op = Op(.stroke, mode: mode) { $0.pts = [p]; $0.r = r; $0.soft = self.softness / 100; $0.strength = self.strength / 100 }; live = d.op
        case .edges, .heal: d.op = Op(.stroke) { $0.pts = [p]; $0.r = r; $0.soft = self.tool == .edges ? 0.4 : 0 }; d.trail = true
        case .lasso, .erase: d.op = Op(.path, mode: tool == .erase ? .add : mode) { $0.pts = [p] }
        default: if let kind = tool.kind { d.op = styled(kind, p, p, mode) }
        }
        drag = d
        if tool.isBrush { draw() }
    }
    func pointerMoved(_ s: Point, _ press: Press = Press()) {
        guard photo != nil else { return }
        let f = framePoint(s), p = mode == .crop ? f : toPhoto(f), r = cropRect
        chipAt = s
        pointer = r.contains(f) ? p : nil
        if drag?.wipe == true { wipe = clamp((f.x - r.x) / r.w); return draw() }
        if drag == nil && onWipe(s) { hover = nil; showChip(); moveCursor(.resizeLeftRight); return draw() }
        if let d = drag, let was = d.pan { cam = Camera(was.s, was.x + s.x - d.at.x, was.y + s.y - d.at.y); fitted = false; return draw() }
        if mode == .crop {
            if let d = drag, let g = d.grip { cropDraft = dragCrop(r, g, p.x - d.from.x, p.y - d.from.y, frame.w, frame.h, ratioValue); return draw() }
            let places: [String: NSCursor.FrameResizePosition] = ["n": .top, "s": .bottom, "w": .left, "e": .right, "nw": .topLeft, "ne": .topRight, "sw": .bottomLeft, "se": .bottomRight], g = gripAt(p)
            return moveCursor(places[g].map { .frameResize(position: $0, directions: .all) } ?? (g == "move" ? .openHand : .arrow))
        }
        if pans || picking { return showCursor() }
        if let d = drag, let g = d.grab { return moveHandle(g, p.x - d.from.x, p.y - d.from.y) }
        if var d = drag {
            if !d.moved && hypot(s.x - d.at.x, s.y - d.at.y) < 5 * density && !tool.isBrush { return }
            d.moved = true
            hover = nil
            if tool == .smart { d.box = box(d.from, p) } else if d.trail { d.op!.pts.append(p) } else if [.brush, .lasso, .erase].contains(tool) { d.op!.pts.append(p); live = d.op } else if tool.kind != nil {
                d.op!.b = press.shift && [.shape, .radial].contains(tool) ? evenly(d.from, p) : p
                live = d.op
            }
            drag = d
            showChip(press)
            return draw()
        }
        if pointer == nil { hover = nil }
        if handleAt(s) != nil { moveCursor(.openHand) } else { showCursor() }
        showChip(press)
        if pointer != nil { lookAt(p) }
        if pointer == nil || tool.isBrush { draw() }
    }
    func pointerUp(_ s: Point, _ press: Press = Press()) {
        held = false
        guard let d = drag else { return }
        drag = nil
        if d.wipe { return }
        if d.pan != nil { return showCursor() }
        if let g = d.grab { if before != nil { if g.op.kind == .lamp { finishLamp() } else { commit() } }; return }
        if d.grip != nil { let c = cropDraft; cropDraft = nil; if let c { commit { $0.crop = c } }; return }
        live = nil
        if tool.finds {
            if tool == .erase && d.moved { draw(); let op = d.op!; later { await self.erase([op]) }; return }
            if d.moved, let b = d.box { draw(); clicking = Task { await takeBox(b, d.mode) }; return }
            guard ai == .ready, cropRect.contains(toFrame(d.from)) else { return }
            clicking = Task { await take(d, press) }
            return
        }
        if tool == .colour {
            if let photo, cropRect.contains(toFrame(d.from)), range != .depth || photo.depth != nil { addOps((range == .colour ? colourOp(d.from, photo, fine: true) : rangeAt(d.from, photo, coarse: false)).with { $0.mode = d.mode }) }
            hover = nil
        } else if d.trail { let op = d.op!, healing = tool == .heal; later { if healing { await self.healSpot(op) } else { await self.refineEdges(op) } } } else if d.moved || tool == .brush, let op = d.op { addOps(op) }
        draw()
    }
    private func take(_ d: Drag, _ press: Press) async {
        guard let mine = photo else { return }
        // A fast click can beat the hover preview, so ask again unless the preview is for this very spot.
        let h = hover?.prompt.points.first
        if h == nil || hypot(h!.x * mine.w - d.from.x, h!.y * mine.h - d.from.y) * cam.s > 6 * density { next = nil; await lookTask?.value; pointer = d.from; lookAt(d.from); await lookTask?.value }
        guard photo === mine, let found = hover else { return }
        if tool == .erase { return later { await self.eraseFound(found) } }
        takeSmart(found, d.mode == .sub ? .sub : press.shift ? .add : found.removing ? .sub : .add)
    }
    private func takeBox(_ b: Area, _ mode: Op.Mode) async {
        guard let mine = photo, ai == .ready, b.w >= 2, b.h >= 2 else { return }
        let prompt = Prompt(box: [clamp(b.x / mine.w), clamp(b.y / mine.h), clamp(b.right / mine.w), clamp(b.bottom / mine.h)]), ticket = reading
        do {
            guard let m = choose(try await brain.predict(prompt), prompt), ticket == reading else { return say("Nothing stood out in that box. Try a tighter one.") }
            m.prompt = prompt; m.op = quickOp(m, mine, outside: reach == .background)
            takeSmart(m, mode)
        } catch { say("Smart masking failed: \(error.localizedDescription)") }
    }
    func pointerLeft() { if drag == nil { pointer = nil; hover = nil; showChip(); draw() } }
    func cancelDrag() { if let before { doc = before }; before = nil; drag = nil; live = nil; cropDraft = nil; draw() }
    /// Right-click steps through the sizes of thing under the pointer.
    func cycleReach() { guard photo != nil, mode == .mask, tool == .smart else { return }; let all = Reach.allCases; setReach(all[(all.firstIndex(of: reach)! + 1) % all.count]) }

    // ---------- Zoom ----------
    func fit() {
        guard photo != nil else { return }
        let crop = mode == .crop, r = crop ? Area(0, 0, frame.w, frame.h) : cropRect, pad = crop ? 16 * density : 0, s = min((viewSize.w - pad) / r.w, (viewSize.h - pad) / r.h, 8 * density)
        cam = Camera(s, (viewSize.w - r.w * s) / 2 - r.x * s, (viewSize.h - r.h * s) / 2 - r.y * s)
        fitted = true
        draw()
    }
    func zoom(_ factor: Double, at: Point? = nil) {
        guard photo != nil else { return }
        let p = at ?? Point(viewSize.w / 2, viewSize.h / 2), s = min(40, max(0.01, cam.s * factor)), k = s / cam.s
        cam = Camera(s, p.x - (p.x - cam.x) * k, p.y - (p.y - cam.y) * k)
        fitted = false
        draw()
    }
    func pan(_ dx: Double, _ dy: Double) { guard photo != nil else { return }; cam.x += dx; cam.y += dy; fitted = false; draw() }
    func resized(_ w: Double, _ h: Double, _ density: Double) { viewSize = (max(1, w), max(1, h)); self.density = density; if fitted { fit() } else { draw() } }
    func compare(_ on: Bool) { if photo != nil && comparing != on { comparing = on; renderer?.comparing = on; draw() } }
    func draw() { redraw() }
}
/// The pixels as a see-through patch: `soft` says how solid each one is.
private func faded(_ px: [UInt8], _ soft: [Float]) -> [UInt8] {
    var c = px
    for i in 0..<soft.count { let a = clamp(soft[i]); for k in 0..<3 { c[i * 4 + k] = UInt8(Float(c[i * 4 + k]) * a) }; c[i * 4 + 3] = UInt8(a * 255) }
    return c
}

let SLIDERS: [(name: String, key: WritableKeyPath<Tone, Double>, low: Double, high: Double)] = [
    ("Exposure", \.exposure, -100, 100), ("Brightness", \.brightness, -100, 100), ("Contrast", \.contrast, -100, 100), ("Highlights", \.highlights, -100, 100), ("Shadows", \.shadows, -100, 100), ("Dehaze", \.dehaze, -100, 100), ("Saturation", \.saturation, -100, 100), ("Vibrance", \.vibrance, -100, 100),
    ("Hue", \.hue, -180, 180), ("Warmth", \.warmth, -100, 100), ("Tint", \.tint, -100, 100), ("Texture", \.texture, -100, 100), ("Sharpness", \.sharpness, -100, 100), ("Grain", \.grain, 0, 100), ("Blur", \.blur, 0, 100), ("Bokeh", \.bokeh, 0, 100),
]
