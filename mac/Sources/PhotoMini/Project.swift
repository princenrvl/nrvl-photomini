// Project files, the crash copy and shared styles, in the same format as PhotoMini for Windows. Everything read back is
// checked field by field, because a file can come from anyone.
import Foundation
import PhotoCore

typealias JSON = [String: Any]
enum Kind { case image, look }

// ---------- The file: a marker, the length of the JSON, the JSON, then every picture in order ----------
private let MARK = Data("PHOTOMINI1\n".utf8)
func pack(_ head: JSON, _ blobs: [(data: Data, type: String)]) throws -> Data {
    let json = try JSONSerialization.data(withJSONObject: head.merging(["blobs": blobs.map { ["size": $0.data.count, "type": $0.type] }]) { $1 })
    var out = MARK
    withUnsafeBytes(of: UInt32(json.count).littleEndian) { out.append(contentsOf: $0) }
    out.append(json)
    for b in blobs { out.append(b.data) }
    return out
}
func unpack(_ file: Data) throws -> (head: JSON, blobs: [Data]) {
    let bad = Trouble("it is not a complete PhotoMini file"), at = file.startIndex + MARK.count
    guard file.count >= MARK.count + 4, file.prefix(MARK.count) == MARK else { throw bad }
    let length = file[at..<at + 4].enumerated().reduce(0) { $0 | Int($1.element) << (8 * $1.offset) }
    var place = at + 4 + length
    guard place <= file.endIndex, let head = try? JSONSerialization.jsonObject(with: file[at + 4..<place]) as? JSON, let list = head["blobs"] as? [Any] else { throw bad }
    let blobs = try list.map { raw -> Data in
        guard let size = (raw as? JSON)?["size"] as? Int, size >= 0, size <= file.endIndex - place else { throw bad }
        defer { place += size }
        return Data(file[place..<place + size])
    }
    guard place == file.endIndex else { throw bad }
    return (head, blobs)
}

// ---------- Out: pictures become numbers that point into the file ----------
struct Writer {
    let keep: (AnyObject, Kind) -> Any?
    private func put(_ o: inout JSON, _ key: String, _ v: AnyObject?, _ kind: Kind) { o[key] = v.flatMap { keep($0, kind) } ?? NSNull() }
    func point(_ p: Point) -> JSON { ["x": p.x, "y": p.y] }
    func area(_ a: Area) -> JSON { ["x": a.x, "y": a.y, "w": a.w, "h": a.h] }
    func op(_ o: Op) -> JSON {
        var j: JSON = ["kind": o.kind.rawValue]
        if o.kind != .invert && o.kind != .patch { j["mode"] = o.mode.rawValue }
        switch o.kind {
        case .bitmap, .patch, .lamp: if let image = o.image { put(&j, "image", image, .image) }
        default: break
        }
        switch o.kind {
        case .bitmap: j.merge(area(o.box)) { $1 }; j["outside"] = o.outside; if let r = o.range { j["range"] = band(r) }
        case .patch: j.merge(area(o.box)) { $1 }; put(&j, "hole", o.hole, .image)
        case .find: j["outside"] = o.outside
        case .range: j.merge(band(o.range!)) { $1 }
        case .stroke: j["pts"] = o.pts.map(point); j["r"] = o.r; j["soft"] = o.soft; j["strength"] = o.strength
        case .path: j["pts"] = o.pts.map(point)
        case .group: j["ops"] = o.ops.map(op); j["soften"] = o.soften; j["grow"] = o.grow; if o.outside { j["outside"] = true }
        case .lamp: j["near"] = o.near
        case .shape: j["shape"] = o.shape
        case .text: j["text"] = o.text; j["stacked"] = o.stacked
        case .radial: j["soft"] = o.soft
        case .invert, .linear, .ray: break
        }
        if [.lamp, .shape, .text, .linear, .radial, .ray].contains(o.kind) { j["a"] = point(o.a); j["b"] = point(o.b) }
        if let n = o.named { j["named"] = n }
        return j
    }
    private func band(_ r: Op.Band) -> JSON { ["of": r.of.rawValue, "from": r.from, "to": r.to, "soft": r.soft] }
    func mask(_ m: Mask) -> JSON {
        let t = m.tone
        var j: JSON = ["ops": m.ops.map(op), "soften": m.soften, "grow": m.grow, "layer": m.layer ?? NSNull(), "wash": t.wash, "washColour": t.washColour, "solid": t.solid, "solidColour": t.solidColour, "lookAmount": t.lookAmount, "pictureAmount": m.pictureAmount, "blend": m.blend, "place": m.inBox ? "box" : "cover",
                       "curves": t.curves.isEmpty ? NSNull() : t.curves.mapValues { $0.map { [$0.x, $0.y] } }, "mixer": t.mixer.isEmpty ? NSNull() : t.mixer]
        for s in SLIDERS { j[s.name.lowercased()] = t[keyPath: s.key] }
        put(&j, "look", t.look, .look); put(&j, "picture", m.picture, .image)
        return j
    }
    func back(_ b: Back) -> JSON { var j: JSON = ["colour": b.colour, "colour2": b.colour2, "amount": b.amount, "shadow": b.shadow, "clean": b.clean]; put(&j, "picture", b.picture, .image); return j }
    func doc(_ d: Doc) -> JSON {
        ["masks": d.masks.map(mask), "active": d.active, "crop": d.crop.map(area) ?? NSNull(), "longest": d.longest ?? NSNull(), "size": d.size.map { ["id": $0.id ?? NSNull(), "w": $0.w, "h": $0.h] as JSON } ?? NSNull(),
         "heals": d.heals.map { h -> JSON in var j = area(h.box); put(&j, "image", h.image, .image); if h.object { j["object"] = true }; return j },
         "level": ["angle": d.level.angle, "vertical": d.level.vertical, "horizontal": d.level.horizontal, "turn": d.level.turn, "flip": d.level.flip] as JSON, "back": back(d.back)]
    }
}

// ---------- In ----------
private let LIMIT = 1e6
private func num(_ v: Any?, _ low: Double, _ high: Double, _ other: Double) -> Double { guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return other }; return clamp(n.doubleValue, low, high) }
private func yes(_ v: Any?) -> Bool { (v as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false }
private func oneOf(_ v: Any?, _ list: [String], _ other: String) -> String { (v as? String).flatMap { list.contains($0) ? $0 : nil } ?? other }
private func colour(_ v: Any?, _ other: String) -> String { (v as? String).flatMap { $0.wholeMatch(of: #/#[0-9a-fA-F]{6}/#) != nil ? $0 : nil } ?? other }
private func list(_ v: Any?, _ most: Int) -> [Any] { Array((v as? [Any] ?? []).prefix(most)) }

/// `find` turns a saved picture or filter back into the real one. It may return nothing.
struct Reader {
    let find: (Kind, Any) -> AnyObject?
    private func picture(_ v: Any?) -> Picture? { v.flatMap { $0 is NSNull ? nil : find(.image, $0) as? Picture } }
    private func point(_ v: Any?) -> Point { let j = v as? JSON; return Point(num(j?["x"], -LIMIT, LIMIT, 0), num(j?["y"], -LIMIT, LIMIT, 0)) }
    private func area(_ j: JSON) -> Area { Area(num(j["x"], -LIMIT, LIMIT, 0), num(j["y"], -LIMIT, LIMIT, 0), num(j["w"], 0, LIMIT, 1), num(j["h"], 0, LIMIT, 1)) }
    private func band(_ j: JSON) -> Op.Band { Op.Band(of: oneOf(j["of"], ["light", "depth"], "light") == "depth" ? .depth : .light, from: num(j["from"], 0, 1, 0), to: num(j["to"], 0, 1, 1), soft: num(j["soft"], 0.01, 1, 0.07)) }
    private func ops(_ v: Any?, _ most: Int, _ deep: Int) -> [Op] { list(v, most).compactMap { op($0, deep) } }
    func op(_ raw: Any, _ deep: Int = 0) -> Op? {
        guard let j = raw as? JSON, let kind = Op.Kind(rawValue: j["kind"] as? String ?? "") else { return nil }
        let o = Op(kind, mode: Op.Mode(rawValue: oneOf(j["mode"], ["add", "sub", "and"], "add"))!), named = (j["named"] as? String).flatMap { NAMES.contains($0) ? $0 : nil }
        switch kind {
        case .invert: return Op(.invert)
        case .bitmap:
            guard let image = picture(j["image"]) else { return nil }
            o.image = image; o.box = area(j); o.outside = yes(j["outside"]); o.named = named; o.range = (j["range"] as? JSON).map(band)
        case .patch:
            guard let image = picture(j["image"]), let hole = picture(j["hole"]) else { return nil }
            o.mode = .add; o.image = image; o.hole = hole; o.box = area(j)
        case .find: guard let named else { return nil }; o.named = named; o.outside = yes(j["outside"])
        case .range: o.range = band(j)
        case .lamp:
            if let raw = j["image"], !(raw is NSNull) { guard let image = picture(raw) else { return nil }; o.image = image }
            o.near = num(j["near"], 0, 1.5, 0.6)
        case .stroke, .path:
            o.pts = list(j["pts"], 50_000).map(point)
            if o.pts.isEmpty { return nil }
            o.r = num(j["r"], 0, LIMIT, 10); o.soft = num(j["soft"], 0, 1, 0.3); o.strength = num(j["strength"], 0, 1, 1)
        case .shape: o.shape = oneOf(j["shape"], ["rect", "ellipse"], "rect")
        case .text: o.text = String((j["text"] as? String ?? "").prefix(60)); o.stacked = yes(j["stacked"])
        case .radial: o.soft = num(j["soft"], 0, 1, 0.7)
        case .linear, .ray: break
        case .group:
            if deep > 8 { return nil }
            o.named = named; o.outside = yes(j["outside"]); o.ops = ops(j["ops"], 2000, deep + 1); o.soften = num(j["soften"], 0, 100, 0); o.grow = num(j["grow"], -50, 50, 0)
        }
        if [.lamp, .shape, .text, .linear, .radial, .ray].contains(kind) { o.a = point(j["a"]); o.b = point(j["b"]) }
        return o
    }
    private func mask(_ raw: Any) -> Mask {
        let j = raw as? JSON ?? [:], m = Mask()
        for s in SLIDERS { m.tone[keyPath: s.key] = num(j[s.name.lowercased()], s.low, s.high, 0) }
        m.tone.wash = num(j["wash"], 0, 100, 0); m.tone.washColour = colour(j["washColour"], m.tone.washColour); m.tone.solid = num(j["solid"], 0, 100, 0); m.tone.solidColour = colour(j["solidColour"], m.tone.solidColour)
        m.tone.lookAmount = num(j["lookAmount"], 0, 100, 100); m.pictureAmount = num(j["pictureAmount"], 0, 100, 100)
        m.blend = oneOf(j["blend"], BLENDS, "screen"); m.inBox = j["place"] as? String == "box"
        m.picture = picture(j["picture"]); m.tone.look = j["look"].flatMap { $0 is NSNull ? nil : find(.look, $0) as? Look }
        if let c = j["curves"] as? JSON { for name in ["all", "red", "green", "blue"] { let p = list(c[name], 16).compactMap { $0 as? [Any] }.map { Point(num($0.first, 0, 1, 0), num($0.dropFirst().first, 0, 1, 0)) }; if p.count > 1 { m.tone.curves[name] = p } } }
        if let x = j["mixer"] as? JSON { for h in HUES { if let v = x[h.name] as? [Any] { m.tone.mixer[h.name] = (0..<3).map { num($0 < v.count ? v[$0] : nil, -100, 100, 0) } } } }
        m.ops = ops(j["ops"], 5000, 0); m.soften = num(j["soften"], 0, 100, 0); m.grow = num(j["grow"], -50, 50, 0); m.layer = (j["layer"] as? String).flatMap { ["front", "effect"].contains($0) ? $0 : nil }
        return m
    }
    func doc(_ raw: Any?) -> Doc {
        let j = raw as? JSON ?? [:], g = j["level"] as? JSON ?? [:], b = j["back"] as? JSON ?? [:], d = Doc(), plain = Back()
        d.masks = list(j["masks"], 200).map(mask)
        if d.masks.isEmpty { d.masks = [Mask()] }
        d.masks[0].ops = []
        d.active = Int(num(j["active"], 0, Double(d.masks.count - 1), 0).rounded())
        if let c = (j["crop"] as? JSON).map(area), c.w >= 1, c.h >= 1 { d.crop = c }
        if j["longest"] is NSNumber { d.longest = Int(num(j["longest"], 1, 8192, 8192).rounded()) }
        if let s = j["size"] as? JSON { d.size = OutSize(id: (s["id"] as? String).flatMap { $0.wholeMatch(of: #/[a-z0-9-]{1,30}/#) != nil ? $0 : nil }, w: Int(num(s["w"], 1, 8192, 1080).rounded()), h: Int(num(s["h"], 1, 8192, 1080).rounded())) }
        d.heals = list(j["heals"], 5000).compactMap { raw in guard let h = raw as? JSON, let image = picture(h["image"]) else { return nil }; return Heal(image, area(h), object: yes(h["object"])) }
        d.level = Level(angle: num(g["angle"], -45, 45, 0), vertical: num(g["vertical"], -100, 100, 0), horizontal: num(g["horizontal"], -100, 100, 0), turn: Int(num(g["turn"], 0, 3, 0).rounded()), flip: yes(g["flip"]))
        d.back = Back(colour: colour(b["colour"], plain.colour), colour2: colour(b["colour2"], plain.colour2), amount: num(b["amount"], 0, 100, plain.amount), picture: picture(b["picture"]), shadow: num(b["shadow"], 0, 100, 0), clean: b["clean"] == nil || yes(b["clean"]))
        return d
    }
}
struct Shown { var result = Result.overlay, format: Format?, quality = 82.0, limit: Int? }
func readView(_ raw: Any?) -> Shown {
    let j = raw as? JSON ?? [:]
    return Shown(result: Result(rawValue: j["result"] as? String ?? "") ?? .overlay, format: Format(rawValue: j["format"] as? String ?? ""), quality: num(j["quality"], 5, 100, 82).rounded(), limit: j["limit"] is NSNumber ? Int(num(j["limit"], 5, 100_000, 200).rounded()) : nil)
}

// ---------- Styles: the look of a photo without the photo, so it fits any other one ----------
struct Style { var masks: [Mask], back: Back, result: Result }
struct SavedStyle: Identifiable { let id = UUID(); var name: String, style: JSON }
/// Places become fractions of the picture. Areas found by name are found again; hand-picked areas cannot travel.
func toStyle(_ doc: Doc, _ result: Result, _ w: Double, _ h: Double) -> (style: Style, left: Int) {
    var left = 0
    func shrink(_ op: Op) -> Op? {
        if let r = op.range { return Op(.range, mode: op.mode) { $0.range = r } }
        if let n = op.named { return Op(.find, mode: op.mode) { $0.named = n; $0.outside = op.outside } }
        if op.kind == .bitmap || op.kind == .patch { left += 1; return nil }
        // A lamp works out its light again for the next photo.
        return scaled(op, 1 / w, 1 / h, 1 / max(w, h)).with { $0.image = nil; if op.kind == .group { $0.ops = op.ops.compactMap(shrink) } }
    }
    let masks = doc.masks.map { m in let ops = m.ops.compactMap(shrink); return m.with { $0.ops = ops } }
    // A mask that loses every area would colour the whole photo, so it is left out.
    return (Style(masks: masks.enumerated().filter { $0.offset == 0 || $0.element.ops.contains { $0.kind != .invert } }.map(\.element), back: doc.back, result: result), left)
}
func fromStyle(_ op: Op, _ w: Double, _ h: Double) -> Op { scaled(op, w, h, max(w, h)).with { o in o.ops = op.ops.map { fromStyle($0, w, h) } } }
private func scaled(_ op: Op, _ x: Double, _ y: Double, _ long: Double) -> Op { op.with { $0.a = Point(op.a.x * x, op.a.y * y); $0.b = Point(op.b.x * x, op.b.y * y); $0.pts = op.pts.map { Point($0.x * x, $0.y * y) }; $0.r = op.r * long } }

// ---------- History: says in a few words what changed between two steps ----------
func describe(_ from: Doc, _ to: Doc) -> String {
    if !same(from.heals, to.heals) { return to.heals.last?.object == true ? "Erased an object" : "Healed a spot" }
    if from.level != to.level { return same(from.masks, to.masks) ? "Straighten and turn" : "Make it best" }
    if from.crop != to.crop && from.size == to.size { return to.crop != nil ? "Crop" : "Reset crop" }
    if from.longest != to.longest || from.size != to.size { return "Size" }
    if from.back != to.back { return "Background" }
    if to.masks.count < from.masks.count { return "Removed a mask" }
    let changed = to.masks.indices.filter { $0 >= from.masks.count || to.masks[$0] !== from.masks[$0] }
    guard let i = changed.first else { return "No change" }
    if changed.count > 1 { return "Style" }
    let m = to.masks[i], was = i < from.masks.count ? from.masks[i] : Mask(), spot = i > 0 ? " on mask \(i)" : "", t = m.tone, o = was.tone
    var words: String?
    let moved = SLIDERS.filter { t[keyPath: $0.key] != o[keyPath: $0.key] }.count + [t.wash != o.wash, t.washColour != o.washColour, t.solid != o.solid, t.solidColour != o.solidColour].count { $0 }
    if moved > 1 { words = t.isPlainLight ? "Reset light and colour" : "Light and colour" } // from Auto, Reset or a pasted look
    else if let s = SLIDERS.first(where: { t[keyPath: $0.key] != o[keyPath: $0.key] }) { words = "\(s.name) \(Int(t[keyPath: s.key].rounded()))" }
    else if t.curves != o.curves { words = "Curves" } else if t.mixer != o.mixer { words = "Colour mixer" } else if t.wash != o.wash { words = "Colour film \(Int(t.wash))" } else if t.washColour != o.washColour { words = "Film colour" }
    else if t.look !== o.look { words = t.look.map { "Filter \($0.name)" } ?? "No filter" } else if t.lookAmount != o.lookAmount { words = "Filter strength \(Int(t.lookAmount))" }
    else if m.picture !== was.picture { words = m.picture != nil ? "Second photo" : "Removed second photo" } else if m.pictureAmount != was.pictureAmount { words = "Second photo strength \(Int(m.pictureAmount))" } else if m.blend != was.blend { words = "Blend" }
    else if t.solid != o.solid { words = "Solid colour \(Int(t.solid))" } else if t.solidColour != o.solidColour { words = "Solid colour" } else if m.soften != was.soften { words = "Soften edge \(Int(m.soften))" } else if m.grow != was.grow { words = "Grow edge \(Int(m.grow))" }
    if !same(m.ops, was.ops) {
        guard let last = m.ops.last else { return "Cleared mask \(i)" }
        if last.kind == .lamp { return m.ops.count > was.ops.count ? "Light" : "Moved the light" }
        if words != nil && was.ops.isEmpty { return "Style" }
        if m.ops.count == was.ops.count { return "Adjusted mask \(i)" }
        if m.ops.count < was.ops.count { return "Changed mask \(i)" }
        if let n = last.named { return "\(last.mode == .sub ? "Behind" : "Found") \(n)" }
        let drawn: [Op.Kind: String] = [.stroke: "Brush", .path: "Lasso", .shape: "Shape", .text: "Text", .linear: "Linear mask", .radial: "Radial mask", .ray: "Ray", .patch: "Hair and soft edges", .invert: "Invert", .group: "Combined masks"]
        return (last.range.map { $0.of == .depth ? "Masked by distance" : "Masked by light" } ?? drawn[last.kind] ?? "Smart mask") + (i > 1 ? spot : "")
    }
    return words.map { $0 + spot } ?? "New mask \(i)"
}

/// The crash copy: the photo once, and the edits after each change. It goes away once the work is saved or left on purpose.
/// One job at a time, in the order they came in.
final class Keeper: Sendable {
    private let folder: URL, line = DispatchQueue(label: "crash copy")
    init(_ folder: URL) { self.folder = folder.appending(path: "unsaved") }
    func keep(_ photo: Data?, _ edits: Data) async throws {
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            line.async { [folder] in
                c.resume(with: Swift.Result {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                    if let photo { try? FileManager.default.removeItem(at: folder.appending(path: "edits")); try photo.write(to: folder.appending(path: "photo"), options: .atomic) }
                    try edits.write(to: folder.appending(path: "edits"), options: .atomic)
                })
            }
        }
    }
    func kept() -> (photo: Data, edits: Data)? { line.sync { guard let p = try? Data(contentsOf: folder.appending(path: "photo")), let e = try? Data(contentsOf: folder.appending(path: "edits")) else { return nil }; return (p, e) } }
    func forget() { line.async { [folder] in try? FileManager.default.removeItem(at: folder) } }
    func forgetNow() { line.sync { try? FileManager.default.removeItem(at: folder) } }
}
