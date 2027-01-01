// Opening, exporting, projects, saved styles, print sheets and many photos at once.
import AppKit
import CoreImage
import ImageIO
import PhotoCore
import UniformTypeIdentifiers

let SRGB = CGColorSpace(name: CGColorSpace.sRGB)!
let RAW = ["cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw"]

// ---------- Reading and writing pictures ----------
struct Pixels: Sendable { var rgba: Data, w: Int, h: Int, from: (w: Int, h: Int) }
/// Reads any picture macOS knows, turned upright, in sRGB, and no larger than `most` on its longest side.
func decode(_ data: Data, _ name: String, most: Int = MOST) throws -> Pixels {
    let bad = Trouble("the file may be damaged or in a format PhotoMini does not read"), ext = (name as NSString).pathExtension.lowercased()
    func drawn(_ w: Int, _ h: Int, _ from: (Int, Int), _ paint: (CGContext) -> Void) throws -> Pixels {
        // Memory of its own, because macOS keeps ordinary memory of this size for later, even when the app is done with it.
        let size = w * h * 4, memory = mmap(nil, size, PROT_READ | PROT_WRITE, MAP_ANON | MAP_PRIVATE, -1, 0)
        guard let memory, memory != MAP_FAILED else { throw Trouble("there is not enough memory") }
        guard let c = CGContext(data: memory, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: SRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { munmap(memory, size); throw bad }
        c.interpolationQuality = .high
        paint(c)
        // Only now, because Data copies a picture of a few pixels and frees the memory at once.
        return Pixels(rgba: Data(bytesNoCopy: memory, count: size, deallocator: .unmap), w: w, h: h, from: (w: from.0, h: from.1))
    }
    if ext == "svg" {
        guard let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { throw bad }
        let k = Double(PROXY) / max(image.size.width, image.size.height), scale = max(1, k), w = min(most, round(half: image.size.width * scale)), h = min(most, round(half: image.size.height * scale))
        return try drawn(max(1, w), max(1, h), (w, h)) { c in
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: false)
            image.draw(in: NSRect(x: 0, y: 0, width: w, height: h))
            NSGraphicsContext.restoreGraphicsState()
        }
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceTypeIdentifierHint: UTType(filenameExtension: ext)?.identifier ?? "public.image"] as CFDictionary), CGImageSourceGetCount(source) > 0 else { throw bad }
    let at = CGImageSourceGetPrimaryImageIndex(source), facts = CGImageSourceCopyPropertiesAtIndex(source, at, nil) as? [CFString: Any] ?? [:]
    let pw = facts[kCGImagePropertyPixelWidth] as? Int ?? 0, ph = facts[kCGImagePropertyPixelHeight] as? Int ?? 0, orientation = facts[kCGImagePropertyOrientation] as? Int ?? 1
    var image: CGImage?
    if orientation == 1 && max(pw, ph) <= most && !RAW.contains(ext) { image = CGImageSourceCreateImageAtIndex(source, at, [kCGImageSourceShouldCache: false] as CFDictionary) }
    // This way round also turns the picture upright, and reads a RAW file itself instead of its small preview.
    else { image = CGImageSourceCreateThumbnailAtIndex(source, at, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: min(most, max(pw, ph, 1))] as CFDictionary) }
    guard let image, CGImageSourceGetStatusAtIndex(source, at) == .statusComplete else { throw bad }
    return try drawn(image.width, image.height, orientation >= 5 ? (ph, pw) : (pw, ph)) { $0.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height)) }
}
/// `pixels` holds four premultiplied bytes for each pixel, or one byte for a mask that becomes see-through white.
func cgImage(_ pixels: [UInt8], _ w: Int, _ h: Int, solid: Bool = false) throws -> CGImage {
    let all = pixels.count == w * h ? pixels.flatMap { [$0, $0, $0, $0] } : pixels
    guard let from = CGDataProvider(data: Data(all) as CFData), let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: SRGB, bitmapInfo: CGBitmapInfo(rawValue: (solid ? CGImageAlphaInfo.noneSkipLast : .premultipliedLast).rawValue), provider: from, decode: nil, shouldInterpolate: true, intent: .defaultIntent) else { throw Trouble("this picture is too large for the memory of this Mac") }
    return image
}
func encode(pixels: [UInt8], w: Int, h: Int, type: String, quality: Double, limit: (min: Int, max: Int)? = nil, dpi: Int? = nil) throws -> Data {
    let image = try cgImage(pixels, w, h, solid: type == "public.jpeg")
    func at(_ q: Double) throws -> Data {
        let data = NSMutableData()
        guard let to = CGImageDestinationCreateWithData(data, type as CFString, 1, nil) else { throw Trouble("this Mac cannot write that format") }
        var facts: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: q]
        if let dpi { facts[kCGImagePropertyDPIWidth] = dpi; facts[kCGImagePropertyDPIHeight] = dpi }
        CGImageDestinationAddImage(to, image, facts as CFDictionary)
        guard CGImageDestinationFinalize(to) else { throw Trouble("this Mac could not write the picture") }
        return data as Data
    }
    let first = try at(quality)
    guard let limit, type != "public.png", first.count < limit.min || first.count > limit.max else { return first }
    // Finds the best quality that keeps the file between two sizes.
    var low = first.count > limit.max ? 0.0 : quality, high = first.count > limit.max ? quality : 1, best: Data?
    for _ in 0..<8 {
        let q = (low + high) / 2, d = try at(q)
        if d.count > limit.max { high = q } else { low = q; if d.count > best?.count ?? 0 { best = d } }
    }
    guard let best else { throw Trouble("This picture cannot fit in \(limit.max / 1000) KB. Choose a smaller size.") }
    return best
}
func weigh(_ n: Int) -> String { n < 1_000_000 ? "\(max(1, round(half: Double(n) / 1e3))) KB" : String(format: "%.1f MB", Double(n) / 1e6) }

// ---------- Questions for the person. Tests answer them without a window. ----------
@MainActor protocol Asker {
    func open(_ kind: Pick, many: Bool) async -> [URL]
    func save(_ name: String, _ ext: String, in folder: URL) async -> URL?
    func folder() async -> URL?
    func discard() -> Bool
}
enum Pick { case photo, picture, cube, style, batch
    var types: [UTType] { switch self {
        case .cube: [UTType(filenameExtension: "cube")!]; case .style: [UTType(filenameExtension: "photostyle")!]
        case .photo: [.image, .rawImage, .svg, PROJECT]; default: [.image, .rawImage, .svg] } }
}
let PROJECT = UTType(filenameExtension: "photomini", conformingTo: .data)!
struct Dialogs: Asker {
    private func run(_ p: NSSavePanel) async -> Bool { if let w = NSApp.mainWindow { await p.beginSheetModal(for: w) == .OK } else { p.runModal() == .OK } }
    func open(_ kind: Pick, many: Bool) async -> [URL] { let p = NSOpenPanel(); p.allowedContentTypes = kind.types; p.allowsMultipleSelection = many; return await run(p) ? p.urls : [] }
    func save(_ name: String, _ ext: String, in folder: URL) async -> URL? { let p = NSSavePanel(); p.directoryURL = folder; p.nameFieldStringValue = name; p.allowedContentTypes = [ext == "photomini" ? PROJECT : UTType(filenameExtension: ext) ?? .data]; return await run(p) ? p.url : nil }
    func folder() async -> URL? { let p = NSOpenPanel(); p.canChooseFiles = false; p.canChooseDirectories = true; p.canCreateDirectories = true; p.message = "Choose where the edited photos go"; p.prompt = "Save here"; return await run(p) ? p.url : nil }
    func discard() -> Bool {
        let a = NSAlert()
        a.alertStyle = .warning; a.messageText = "Leave this photo without saving?"; a.informativeText = "Changes since your last save or export will be lost."
        a.addButton(withTitle: "Keep editing"); a.addButton(withTitle: "Leave photo")
        return a.runModal() == .alertSecondButtonReturn
    }
}
func reveal(_ file: URL) { NSWorkspace.shared.activateFileViewerSelecting([file]) }

enum Purpose { case blend, back, match, double, sticker }
struct Batch { var title = "", note = "", done = 0, total = 1, over = true }

extension Studio {
    // ---------- Opening ----------
    func load(_ data: Data, _ name: String) async throws -> (photo: Photo, from: (w: Int, h: Int)?) {
        let p = try await away { try decode(data, name) }
        return (Photo(image: gpu.picture(p.rgba, p.w, p.h), file: name, source: data), max(p.from.w, p.from.h) > MOST ? p.from : nil)
    }
    func show(_ p: Photo, _ d: Doc = Doc(), _ view: Shown = Shown()) {
        photo = p
        renderer = Renderer(p, d)
        doc = d; before = nil; past = []; future = []
        hover = nil; live = nil; pointer = nil; wipe = nil; drag = nil; picking = false; levels = nil; comparing = false; lesson = nil; encoded = nil
        mode = .mask; tool = .smart; result = view.result; format = view.format; limit = view.limit; quality = view.quality; ratio = "free"; action = .add
        fitted = true; projectFile = nil
        ai = ai == .ready ? .reading : ai
        swatches = [:]; plainSwatch = nil; ideas = []
        showCursor(); refresh()
        reading += 1
        Task { await readPhoto() }
    }
    private func opened(_ name: String, _ work: () async throws -> Void) async {
        if opening || drag != nil || (dirty && !ask.discard()) { return }
        opening = true
        defer { opening = false }
        do { try await busy("Opening…", work) } catch { print(error.localizedDescription); say("Could not open \(name): \(error.localizedDescription).") }
    }
    func open(_ url: URL) async {
        do {
            let data = try await away { try Data(contentsOf: url) }
            await open(data, url.lastPathComponent, url)
        } catch { say("Could not open \(url.lastPathComponent): \(error.localizedDescription)") }
    }
    func open(_ data: Data, _ name: String, _ url: URL? = nil) async {
        switch (name as NSString).pathExtension.lowercased() {
        case "cube": addCube(data, name)
        case "photostyle": addStyle(data, name)
        case "photomini":
            await opened(name) {
                let (head, blobs) = try unpack(data)
                guard let first = blobs.first else { throw Trouble("it holds no photo") }
                let (p, _) = try await load(first, fileName(head)), (d, view) = try await readProject(head, Array(blobs.dropFirst()))
                show(p, d, view)
                projectFile = url
            }
        default:
            await opened(name) {
                let (p, from) = try await load(data, name)
                show(p)
                if let from { say("This photo is \(from.w) × \(from.h) px. PhotoMini works up to 8K, so it was scaled to \(p.image.w) × \(p.image.h).") }
            }
        }
    }
    func pickPhoto() { Task { if let u = await ask.open(.photo, many: false).first { await open(u) } } }
    func paste() {
        let board = NSPasteboard.general
        if let u = (board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL])?.first { Task { await open(u) } } else if let d = board.data(forType: .png) ?? board.data(forType: .tiff) { Task { await open(d, "pasted.png") } }
    }
    private func fileName(_ head: JSON) -> String { String((((head["photo"] as? JSON)?["file"] as? String) ?? "photo").prefix(200)) }

    // ---------- Projects ----------
    private func readProject(_ head: JSON, _ blobs: [Data]) async throws -> (Doc, Shown) {
        let raw = try await away { blobs.map { try? decode($0, "picture.png") } }, pictures = raw.map { $0.map { gpu.picture($0.rgba, $0.w, $0.h) } }
        return (Reader { kind, v in kind == .look ? self.lookIn(v) : (v as? Int).flatMap { pictures.indices.contains($0) ? pictures[$0] : nil } }.doc(head["doc"]), readView(head["view"]))
    }
    private func freeze(_ p: Photo, whole: Bool) throws -> Data {
        var pictures: [Picture] = []
        let flat = Writer { v, kind in
            guard kind == .image else { return self.lookOut(v as! Look) }
            if let i = pictures.firstIndex(where: { $0 === v }) { return i }
            pictures.append(v as! Picture)
            return pictures.count - 1
        }.doc(doc)
        let view: JSON = ["result": result.rawValue, "format": format?.rawValue ?? NSNull(), "quality": quality, "limit": limit ?? NSNull()]
        let type = UTType(filenameExtension: (p.file as NSString).pathExtension)?.preferredMIMEType ?? ""
        return try pack(["version": 1, "photo": ["file": p.file, "type": type], "view": view, "whole": whole, "doc": flat], (whole ? [(p.source, type)] : []) + pictures.map { (try $0.pngData(), "image/png") })
    }
    func saveProject(fresh: Bool = false) async {
        guard let p = photo else { return }
        await settled()
        do {
            var file = fresh ? nil : projectFile
            if file == nil { file = await ask.save("\(p.name).photomini", "photomini", in: .documentsDirectory) }
            guard let file, photo === p else { return }
            let state = doc, data = try freeze(p, whole: true)
            try await away { try data.write(to: file, options: .atomic) }
            if photo === p { projectFile = file; p.exported = state; refresh() }
            say("Project saved, \(weigh(data.count)).", "Show file") { reveal(file) }
        } catch { say("Could not save the project: \(error.localizedDescription)") }
    }
    /// A copy of unsaved work, written a moment after each change, so a crash or power cut loses nothing.
    func keepSoon() {
        keepTimer?.cancel()
        keepTimer = Task {
            try? await Task.sleep(for: .milliseconds(1200))
            await closeUps?.value
            guard !Task.isCancelled, let p = photo, dirty, before == nil else { return }
            do {
                let edits = try freeze(p, whole: false), first = !p.kept
                p.kept = true
                try await keeper.keep(first ? p.source : nil, edits)
                if photo === p && !dirty { keeper.forget() }
            } catch { p.kept = false; print("No crash copy: \(error.localizedDescription)") }
        }
    }
    func offerKept() {
        guard let kept = keeper.kept() else { return }
        say("PhotoMini closed before your last photo was saved.", "Bring it back") { [self] in
            Task {
                await opened("your unsaved photo") {
                    let (head, blobs) = try unpack(kept.edits), (p, _) = try await load(kept.photo, fileName(head)), (d, view) = try await readProject(head, blobs)
                    p.recovered = true
                    show(p, d, view)
                }
            }
        }
        toast?.stay = { [self] in keeper.forget() }
        toastTimer?.cancel() // waits for an answer
    }

    // ---------- Export ----------
    var exportKind: Result { !hasMask || comparing ? .photo : result == .overlay ? .cutout : result }
    var fileFormat: Format { format ?? ([.cutout, .mask].contains(exportKind) || photo?.isPNG == true ? .png : .jpeg) }
    func makeFile(_ p: Photo? = nil, _ d: Doc? = nil, _ type: Format? = nil) async throws -> Data {
        guard let p = p ?? photo else { throw Trouble("there is no photo") }
        let d = d ?? doc, r = Renderer(p, d), out = r.outSize, shown = !d.masks.contains { !$0.ops.isEmpty } || comparing ? .photo : result == .overlay ? Result.cutout : result, size = readySize(d.size?.id)
        let kind = type ?? format ?? ([.cutout, .mask].contains(shown) || p.isPNG ? .png : .jpeg)
        r.comparing = comparing
        let l = r.still(out.w, out.h, shown, solid: kind == .jpeg), px = gpu.read(l), q = quality / 100
        r.forget(); gpu.forget()
        let most = type == nil ? limit.map { (min: size?.max == $0 ? (size?.min ?? 0) * 1000 : 0, max: $0 * 1000) } : nil, w = l.w, h = l.h
        return try await away { try encode(pixels: px, w: w, h: h, type: kind.type, quality: q, limit: most, dpi: size?.dpi) }
    }
    func export() async {
        guard let mine = photo, progress == nil else { return }
        progress = 0
        defer { progress = nil }
        await settled() // a quick click on Export would otherwise save the rough first mask
        guard photo === mine else { return }
        do {
            let kind = exportKind, state = doc, ext = fileFormat.ext, data = try await busy("Exporting…") { try await self.makeFile() }
            guard let file = await ask.save("\(mine.name)-\(kind == .photo ? "edited" : kind.rawValue).\(ext)", ext, in: .picturesDirectory) else { return }
            try await away { try data.write(to: file, options: .atomic) }
            mine.exported = state
            refresh()
            say("Saved, \(weigh(data.count)).", "Show file") { reveal(file) }
        } catch { say("Export failed: \(error.localizedDescription)") }
    }
    func copyPicture() async {
        guard photo != nil else { return }
        await settled()
        do {
            let data = try await makeFile(nil, nil, .png)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setData(data, forType: .png)
            say("Copied. Paste it into another app.")
        } catch { say("Could not copy the picture: \(error.localizedDescription)") }
    }
    func weighSoon() {
        weighTimer?.cancel()
        weight = "Measuring…"
        weighTimer = Task {
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled, let p = photo else { return }
            do {
                let data = try await makeFile(), o = outSize, px = try await away { try decode(data, "x") }
                guard !Task.isCancelled, mode == .compress, photo === p else { return }
                encoded = gpu.picture(px.rgba, px.w, px.h)
                weight = "\(weigh(data.count)), \(o.w) × \(o.h) px (original \(weigh(p.source.count)))"
                draw()
            } catch { if !Task.isCancelled { weight = error.localizedDescription } }
        }
    }

    // ---------- Second photos, filters and matching ----------
    func pickPicture(_ why: Purpose) {
        guard let p = photo else { return }
        Task { if let u = await ask.open(.picture, many: false).first, photo === p { await usePicture(u, why) } }
    }
    func usePicture(_ url: URL, _ why: Purpose) async {
        guard let p = photo else { return }
        let name = url.lastPathComponent
        do {
            let px = try await busy(why == .match ? "Matching colours…" : "Opening…") { try await away { try decode(Data(contentsOf: url), name, most: why == .match ? 512 : 4096) } }
            guard photo === p else { return }
            if why == .match {
                let s = fitted(p.w, p.h, 512), mine = tile(p, .whole, s.w, s.h).rgba, table = try await away { matchTable(mine, [UInt8](px.rgba)) }
                guard photo === p else { return }
                addLook(Look(name: String("Like \((name as NSString).deletingPathExtension)".prefix(40)), group: "Mine", size: 33, table: table), 90)
                return say("Matched. Strength on the right sets how much of it you keep.")
            }
            let picture = gpu.picture(px.rgba, px.w, px.h)
            switch why {
            case .double: await applyStyle("double", picture)
            case .sticker: await applyStyle("sticker", picture)
            case .back: result = .picture; commit { $0.back.picture = picture }
            default: showPhoto(); commit(edit { $0.picture = picture })
            }
        } catch { say("Could not open \(name) as a second photo.") }
    }
    private func addLook(_ look: Look, _ amount: Double? = nil) { looks.append(look); group = "Mine"; if photo != nil { showPhoto(); commit(edit { $0.tone.look = look; if let amount { $0.tone.lookAmount = amount } }) } }
    func addCube(_ data: Data, _ name: String) {
        do {
            guard data.count <= 20_000_000 else { throw Trouble("the file is too large") }
            addLook(try parseCube(String(decoding: data, as: UTF8.self), name: (name as NSString).deletingPathExtension))
            if photo == nil { say("Added the filter \(looks.last!.name). Open a photo to use it.") }
        } catch { say("Could not add \(name): \(error.localizedDescription).") }
    }
    func pickFile(_ kind: Pick) { Task { if let u = await ask.open(kind, many: false).first { await open(u) } } }
    /// Filters travel as three bytes for each colour, so a style file stays small and opens anywhere.
    func lookOut(_ look: Look) -> JSON {
        if let key = look.key { return ["id": key] }
        let size = min(33, look.size), n = Double(size - 1)
        let table = size == look.size ? look.table : (0..<size * size * size).flatMap { i -> [Float] in let c = sample(look.table, look.size, RGB(Double(i % size) / n, Double(i / size % size) / n, Double(i / size / size) / n)); return [Float(c.x), Float(c.y), Float(c.z), 1] }
        return ["name": look.name, "size": size, "table": Data(narrow(table)).base64EncodedString()]
    }
    func lookIn(_ raw: Any) -> Look? {
        guard let j = raw as? JSON else { return nil }
        if let id = j["id"] as? String { return looks.first { $0.key == id } }
        let name = String((j["name"] as? String ?? "Filter").prefix(80))
        guard let size = j["size"] as? Int, (2...33).contains(size), let bytes = (j["table"] as? String).flatMap({ Data(base64Encoded: $0) }), bytes.count == size * size * size * 3 else { return nil }
        let table = widen([UInt8](bytes))
        if let known = looks.first(where: { $0.group == "Mine" && $0.name == name && $0.size == size && zip($0.table, table).allSatisfy { abs($0 - $1) < 0.003 } }) { return known }
        looks.append(Look(name: name, group: "Mine", size: size, table: table))
        return looks.last
    }

    // ---------- My styles ----------
    func readStyles() -> [SavedStyle] {
        guard let raw = settings.data(forKey: "styles"), let list = try? JSONSerialization.jsonObject(with: raw) as? [JSON] else { return [] }
        return list.compactMap { j in (j["style"] as? JSON).map { SavedStyle(name: j["name"] as? String ?? "Style", style: $0) } }
    }
    func keepStyles() { settings.set(try? JSONSerialization.data(withJSONObject: styles.map { ["name": $0.name, "style": $0.style] as JSON }), forKey: "styles") }
    private func flat(_ s: Style, _ lost: @escaping () -> Void = {}) -> JSON {
        let w = Writer { v, kind in if kind == .look { return self.lookOut(v as! Look) }; lost(); return nil }
        return ["masks": s.masks.map(w.mask), "back": w.back(s.back), "result": s.result.rawValue]
    }
    func saveStyle(_ name: String) {
        guard let photo else { return }
        let given = name.trimmingCharacters(in: .whitespaces), name = given.isEmpty ? "Look \(styles.count + 1)" : String(given.prefix(40)), (style, left) = toStyle(doc, result, photo.w, photo.h)
        var pictures = 0
        styles.append(SavedStyle(name: name, style: flat(style) { pictures += 1 }))
        keepStyles()
        let lost = [left > 0 ? "areas you picked by hand" : nil, pictures > 0 ? "second photos" : nil].compactMap { $0 }.joined(separator: " and ")
        say(lost.isEmpty ? "Saved \(name)." : "Saved \(name). A style cannot carry \(lost), so those stay with this photo.")
    }
    private func readStyle(_ raw: JSON) -> Style { let d = Reader { kind, v in kind == .look ? self.lookIn(v) : nil }.doc(["masks": raw["masks"], "back": raw["back"]].compactMapValues { $0 }); return Style(masks: d.masks, back: d.back, result: readView(raw).result) }
    func addStyle(_ data: Data, _ name: String) {
        do {
            guard data.count <= 5_000_000 else { throw Trouble("the file is too large") }
            guard let j = try? JSONSerialization.jsonObject(with: data) as? JSON, j["photomini"] as? String == "style", let raw = j["style"] as? JSON else { throw Trouble("it is not a style file") }
            let s = SavedStyle(name: String((j["name"] as? String ?? "Style").prefix(40)), style: flat(readStyle(raw)))
            styles.append(s)
            keepStyles()
            say("Added the style \(s.name).", photo == nil ? nil : "Use it") { [self] in Task { await wear(s.style) } }
        } catch { say("Could not add \(name): \(error.localizedDescription).") }
    }
    func shareStyle(_ s: SavedStyle) async {
        guard let file = await ask.save("\(s.name).photostyle", "photostyle", in: .documentsDirectory) else { return }
        do { try JSONSerialization.data(withJSONObject: ["photomini": "style", "name": s.name, "style": s.style] as JSON).write(to: file, options: .atomic); say("Style saved.", "Show file") { reveal(file) } } catch { say("Could not save the style: \(error.localizedDescription)") }
    }
    /// Fits a style to a photo: places are scaled, and areas with a name are looked up again.
    func dress(_ style: Style, _ p: Photo) async throws -> (masks: [Mask], back: Back, missing: Set<String>) {
        var missing = Set<String>(), masks: [Mask] = []
        func place(_ list: [Op]) async throws -> [Op] {
            var out: [Op] = []
            for o in list {
                switch o.kind {
                case .find: if let f = try await findNamed(o.named!, p) { out.append(f.with { $0.outside = o.outside; $0.mode = o.mode }) } else { missing.insert(o.outside ? "background" : o.named!) }
                case .range: let r = o.range!; if r.of == .depth { _ = try await depthOf(p) }; out.append(rangeOp(r.of, r.from, r.to, r.soft, p).with { $0.mode = o.mode })
                case .group: let ops = try await place(o.ops); out.append(o.with { $0.ops = ops })
                case .lamp: _ = try await depthOf(p); let f = fromStyle(o, p.w, p.h); out.append(lampOp(f.a, f.b, fine: true, p).with { $0.mode = o.mode })
                default: out.append(fromStyle(o, p.w, p.h))
                }
            }
            return out
        }
        for m in style.masks { let was = missing.count, ops = try await place(m.ops); if missing.count == was { masks.append(m.with { $0.ops = ops }) } } // half a mask would colour the wrong places
        return (masks, style.back, missing)
    }
    func wear(_ raw: JSON) async {
        guard let p = photo else { return }
        do {
            let style = readStyle(raw), (masks, back, missing) = try await busy("Fitting the style…") { try await self.dress(style, p) }
            guard photo === p else { return }
            result = style.result
            commit { $0.masks = masks.count > 1 ? masks : masks + [Mask()]; $0.back = back; $0.active = min(1, masks.count - 1) }
            if !missing.isEmpty { say("This photo has no \(missing.sorted().joined(separator: " or ")), so that part of the style was left out.") }
        } catch { say("That style did not work here: \(error.localizedDescription)") }
    }

    // ---------- Many photos ----------
    func pickMany() { guard photo != nil else { return }; Task { let files = await ask.open(.batch, many: true); if !files.isEmpty { await editMany(files) } } }
    func editMany(_ files: [URL]) async {
        guard let first = photo else { return }
        await settled()
        let (style, left) = toStyle(doc, result, first.w, first.h), size = doc.size, longest = doc.longest, F = frame
        let shape = doc.crop.map { (x: ($0.x + $0.w / 2) / F.w, y: ($0.y + $0.h / 2) / F.h, ratio: $0.w / $0.h) }
        guard let folder = await ask.folder() else { return }
        var failed: [String] = [], missing = Set<String>(), done = 0
        stopBatch = false
        batch = Batch(total: files.count, over: false)
        panel = .batch
        func wants(_ ops: [Op]) -> Bool { ops.contains { $0.named?.hasPrefix("subject") == true || $0.named == "background" || wants($0.ops) } }
        let needsAI = style.masks.contains { wants($0.ops) }
        if needsAI { reading += 1; ai = ai == .failed ? .failed : .reading } // the model is busy with other photos until the end
        for (i, file) in files.enumerated() where !stopBatch {
            batch.title = "Photo \(i + 1) of \(files.count)"; batch.done = i; batch.note = file.lastPathComponent
            do {
                let (p, _) = try await load(away { try Data(contentsOf: file) }, file.lastPathComponent)
                if needsAI { try await brain.look(tile(p, .whole, 1024, 1024, grey: true)) }
                let (masks, back, none) = try await dress(style, p)
                missing.formUnion(none)
                let cut: Area? = if let ready = readySize(size?.id) { try await framed(ready, p, (p.w, p.h)) { $0 }.crop } else { shape.map { cropAround(Point($0.x * p.w, $0.y * p.h), $0.ratio, p.w, p.h) } }
                let d = Doc { $0.masks = masks; $0.back = back; $0.crop = cut; $0.size = size; $0.longest = longest }, data = try await makeFile(p, d)
                try await away { try writeNew(data, folder, "\(p.name)-edited") }
                done += 1
            } catch { print(error.localizedDescription); failed.append(file.lastPathComponent) }
        }
        if needsAI { ai = ai == .failed ? .failed : .ready; await readPhoto() } // the model must look at the photo on screen again
        let notes = [failed.isEmpty ? nil : "Not saved: \(failed.prefix(6).joined(separator: ", "))\(failed.count > 6 ? " and \(failed.count - 6) more" : "").", missing.isEmpty ? nil : "Some photos had no \(missing.sorted().joined(separator: " or ")), so that part was left out.", left > 0 ? "Areas you picked by hand belong to the first photo, so they were left out." : nil].compactMap { $0 }
        batch = Batch(title: "\(done) of \(files.count) photos saved", note: notes.isEmpty ? "The first photo was not changed." : notes.joined(separator: " "), done: files.count, total: files.count, over: true)
        refresh()
    }

    // ---------- Print sheet ----------
    func openSheet() async { let p = photo; await settled(); if photo === p, readySize(doc.size?.id)?.mm != nil { drawSheet(); panel = .sheet } }
    func drawSheet() {
        guard let photo, let mm = readySize(doc.size?.id)?.mm, let paper = PAPERS.first(where: { $0.id == paper }) else { return }
        let (w, h, spots) = sheetLayout(mm, paper.mm)
        func px(_ v: Double) -> Int { round(half: v * 300 / 25.4) } // 300 dots to the inch
        let one = Renderer(photo, doc).still(px(mm[0]), px(mm[1]), exportKind, solid: true), c = gpu.layer(px(w), px(h)), line = RGB(repeating: 0.71)
        gpu.fill(c, RGB(1, 1, 1))
        for s in spots {
            let a = Area(Double(px(s.x)), Double(px(s.y)), Double(one.w), Double(one.h))
            gpu.fill(c, line, at: Area(a.x - 1, a.y - 1, a.w + 2, a.h + 2))
            gpu.draw(one, on: c, at: a)
        }
        sheet = try? cgImage(gpu.read(c), c.w, c.h, solid: true)
        sheetNote = "\(spots.count) photos of \(mm.map { $0.formatted() }.joined(separator: " × ")) mm. Print at 100%, not “fit to page”, then cut along the lines."
    }
    func saveSheet() async {
        guard let photo, let sheet, let px = sheet.dataProvider?.data as Data? else { return }
        let w = sheet.width, h = sheet.height
        do {
            let data = try await away { try encode(pixels: [UInt8](px), w: w, h: h, type: "public.jpeg", quality: 0.95, dpi: 300) }
            guard let file = await ask.save("\(photo.name)-print-sheet.jpg", "jpg", in: .picturesDirectory) else { return }
            try data.write(to: file, options: .atomic)
            panel = nil
            say("Print sheet saved, \(weigh(data.count)).", "Show file") { reveal(file) }
        } catch { say("Could not save the print sheet: \(error.localizedDescription)") }
    }
}
/// Never replaces a photo: a taken name gets a number.
private func writeNew(_ data: Data, _ folder: URL, _ stem: String) throws {
    let ext = data.starts(with: [0xff, 0xd8]) ? "jpg" : data.starts(with: [0x89, 0x50]) ? "png" : "heic"
    for i in 1... {
        do { return try data.write(to: folder.appending(path: i == 1 ? "\(stem).\(ext)" : "\(stem) \(i).\(ext)"), options: .withoutOverwriting) } catch CocoaError.fileWriteFileExists {}
    }
}
