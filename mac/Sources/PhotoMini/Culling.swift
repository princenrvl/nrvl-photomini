// Choosing the best of many photos. It suggests what to keep and copies that; the photos themselves are never changed.
import AppKit
import CoreImage
import ImageIO
import PhotoCore

struct Candidate: Identifiable, Sendable { let id: Int, url: URL, shot: Shot, thumb: CGImage; var note = "", keep = true }
struct Cull { var total = 0, done = 0, groups: [[Candidate]] = [], unread: [String] = []
    var all: [Candidate] { groups.flatMap { $0 } }
}

/// True when somebody in the picture has both eyes closed. Small faces are left out, because nobody can tell there.
func eyesShut(_ image: CGImage) -> Bool {
    guard let d = CIDetector(ofType: CIDetectorTypeFace, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]) else { return false }
    return d.features(in: CIImage(cgImage: image), options: [CIDetectorEyeBlink: true]).contains { f in (f as? CIFaceFeature).map { $0.bounds.width >= 60 && $0.leftEyeClosed && $0.rightEyeClosed } ?? false }
}
private func shrunk(_ image: CGImage, _ most: Double) throws -> Tile {
    let k = min(1, most / Double(max(image.width, image.height))), w = max(1, round(half: Double(image.width) * k)), h = max(1, round(half: Double(image.height) * k))
    var out = [UInt8](repeating: 0, count: w * h * 4)
    try out.withUnsafeMutableBytes { b in
        guard let c = CGContext(data: b.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: SRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { throw Trouble("there is not enough memory") }
        c.interpolationQuality = .high
        c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    }
    return Tile(rgba: out, w: w, h: h)
}
private func candidate(_ id: Int, _ url: URL) throws -> Candidate {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(source) > 0 else { throw Trouble("PhotoMini does not read it") }
    let i = CGImageSourceGetPrimaryImageIndex(source)
    func glance(_ key: CFString) -> CGImage? { CGImageSourceCreateThumbnailAtIndex(source, i, [key: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1600] as CFDictionary) }
    // A RAW file carries a ready preview, which is many times faster than reading the file itself.
    let preview = RAW.contains(url.pathExtension.lowercased()) ? glance(kCGImageSourceCreateThumbnailFromImageIfAbsent) : nil
    guard let image = preview.flatMap({ max($0.width, $0.height) >= 640 ? $0 : nil }) ?? glance(kCGImageSourceCreateThumbnailFromImageAlways), CGImageSourceGetStatusAtIndex(source, i) == .statusComplete else { throw Trouble("PhotoMini does not read it") }
    let small = try shrunk(image, 640)
    var shot = look(small.rgba, small.w, small.h)
    shot.shut = eyesShut(image)
    let exif = (CGImageSourceCopyPropertiesAtIndex(source, i, nil) as? [CFString: Any])?[kCGImagePropertyExifDictionary] as? [CFString: Any], f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = .gmt; f.dateFormat = "yyyy:MM:dd HH:mm:ss"
    shot.time = (exif?[kCGImagePropertyExifDateTimeOriginal] as? String).flatMap(f.date(from:))?.timeIntervalSince1970
    // Kept as a small file and drawn when it shows, so a thousand photos still fit in memory.
    let t = try shrunk(image, 480), jpeg = try encode(pixels: t.rgba, w: t.w, h: t.h, type: "public.jpeg", quality: 0.8)
    guard let from = CGImageSourceCreateWithData(jpeg as CFData, nil), let thumb = CGImageSourceCreateImageAtIndex(from, 0, [kCGImageSourceShouldCache: false] as CFDictionary) else { throw Trouble("there is not enough memory") }
    return Candidate(id: id, url: url, shot: shot, thumb: thumb)
}
private func sorted(_ found: [Candidate]) -> [[Candidate]] {
    let named = found.sorted { $0.url.lastPathComponent.localizedStandardCompare($1.url.lastPathComponent) == .orderedAscending }
    let list = named.allSatisfy { $0.shot.time != nil } ? named.enumerated().sorted { ($0.element.shot.time!, $0.offset) < ($1.element.shot.time!, $1.offset) }.map(\.element) : named
    return group(list.map(\.shot)).map { g in
        let pick = choose(g.map { list[$0].shot })
        return g.enumerated().map { k, i in var c = list[i]; c.keep = k == pick.keep; c.note = pick.notes[k]; return c }
    }
}

extension Studio {
    func pickCull() { Task { let files = await ask.open(.batch, many: true); if !files.isEmpty { await cullPhotos(files) } } }
    func cullPhotos(_ files: [URL]) async {
        cull = Cull(total: files.count)
        panel = .cull
        stopBatch = false
        var found: [Candidate] = [], next = 0
        await withTaskGroup(of: (Int, Candidate?).self) { g in
            // Not on Swift's own threads: the face check waits for more of them, and a Mac with few cores would freeze.
            let job: @Sendable (Int) async -> (Int, Candidate?) = { i in
                await withCheckedContinuation { k in DispatchQueue.global(qos: .userInitiated).async { k.resume(returning: (i, autoreleasepool { try? candidate(i, files[i]) })) } }
            }
            while next < min(4, files.count) { let i = next; g.addTask(priority: .userInitiated) { await job(i) }; next += 1 }
            for await (i, c) in g {
                if let c { found.append(c) } else { cull.unread.append(files[i].lastPathComponent) }
                cull.done += 1
                if next < files.count && !stopBatch { let i = next; g.addTask(priority: .userInitiated) { await job(i) }; next += 1 }
            }
        }
        if stopBatch { panel = nil; return }
        let all = found
        cull.groups = await Task.detached { sorted(all) }.value
    }
    func setKept(_ id: Int, _ on: Bool) { for g in cull.groups.indices { for i in cull.groups[g].indices where cull.groups[g][i].id == id { cull.groups[g][i].keep = on } } }
    func copyKept() async {
        let kept = cull.all.filter(\.keep).map(\.url)
        guard !kept.isEmpty, let folder = await ask.folder() else { return }
        let (done, failed) = await busy("Copying…") { await Task.detached { () -> ([URL], [String]) in
            var done: [URL] = [], failed: [String] = []
            for u in kept { do { done.append(try copyNew(u, folder)) } catch { print(error.localizedDescription); failed.append(u.lastPathComponent) } }
            return (done, failed)
        }.value }
        panel = nil
        let text = "\(done.count) of \(kept.count) photos copied." + (failed.isEmpty ? "" : " Not copied: \(failed.prefix(6).joined(separator: ", "))\(failed.count > 6 ? " and \(failed.count - 6) more" : "").")
        if let first = done.first { say(text, "Show files") { reveal(first) } } else { say(text) }
    }
}
/// Never replaces a photo: a taken name gets a number.
private func copyNew(_ from: URL, _ folder: URL) throws -> URL {
    let stem = from.deletingPathExtension().lastPathComponent, ext = from.pathExtension.isEmpty ? "" : ".\(from.pathExtension)"
    for i in 1... {
        let to = folder.appending(path: i == 1 ? stem + ext : "\(stem) \(i)\(ext)")
        do { try FileManager.default.copyItem(at: from, to: to); return to } catch CocoaError.fileWriteFileExists {}
    }
    throw Trouble("no free name")
}
