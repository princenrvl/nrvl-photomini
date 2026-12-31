// Opens projects made by the first version and compares the result with the picture that version exported.
// Give the folder in PHOTOMINI_PARITY. tools/parity.mjs fills it.
import AppKit
import PhotoCore
import Testing
@testable import PhotoMini

private let folder = ProcessInfo.processInfo.environment["PHOTOMINI_PARITY"].map { URL(filePath: $0) }

@MainActor @Suite(.serialized, .enabled(if: folder != nil)) struct ParityTests {
    @Test func looksLikeTheFirstVersion() async throws {
        let r = Rig.shared, files = try FileManager.default.contentsOfDirectory(at: folder!, includingPropertiesForKeys: nil).filter { $0.pathExtension == "photomini" }.sorted { $0.path < $1.path }
        #expect(!files.isEmpty)
        for f in files {
            let name = f.deletingPathExtension().lastPathComponent
            await r.s.open(f)
            let mine = try await r.file(), old = Shot(px: try decode(Data(contentsOf: folder!.appending(path: "\(name).old.png")), "o.png"))
            try encode(pixels: [UInt8](mine.px.rgba), w: mine.px.w, h: mine.px.h, type: "public.png", quality: 1).write(to: folder!.appending(path: "\(name).new.png"))
            guard mine.px.w == old.px.w, mine.px.h == old.px.h else { Issue.record("\(name): \(mine.px.w) x \(mine.px.h), not \(old.px.w) x \(old.px.h)"); continue }
            let d = zip(mine.px.rgba, old.px.rgba).map { abs(Int($0) - Int($1)) }, mean = Double(d.reduce(0, +)) / Double(d.count), far = Double(d.count { $0 > 8 }) / Double(d.count)
            print(String(format: "PAR %-12@ mean %.3f  over 8: %.3f%%  most %d", name as NSString, mean, far * 100, d.max()!))
            #expect(mean < 1 && far < 0.03, "\(name)") // growing a soft gradient makes rounding in the blur eight times bigger
        }
    }
    /// Saves projects for the first version to open.
    @Test func writesProjectsForTheFirstVersion() async throws {
        let r = Rig.shared, back = folder!.appending(path: "back"); try FileManager.default.createDirectory(at: back, withIntermediateDirectories: true)
        for f in try FileManager.default.contentsOfDirectory(at: folder!, includingPropertiesForKeys: nil) where f.pathExtension == "photomini" {
            await r.s.open(f); r.s.ask = Answers(folderURL: back); await r.s.saveProject(fresh: true)
            let made = back.appending(path: "\(r.s.photo!.name).photomini"), name = f.deletingPathExtension().lastPathComponent, to = back.appending(path: "\(name).photomini")
            if made != to { _ = try? FileManager.default.removeItem(at: to); try FileManager.default.moveItem(at: made, to: to) }
            try await r.s.makeFile(nil, nil, .png).write(to: back.appending(path: "\(name).new.png"))
        }
        r.s.ask = Answers(folderURL: r.out)
    }
    /// The main subject of every photo in `subjects`, against the mask the first version found. In flower.jpg a second flower barely touches the first, and only this version joins them.
    @Test func findsTheSameSubjects() async throws {
        let r = Rig.shared, dir = folder!.appending(path: "subjects")
        for f in try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).filter({ $0.pathExtension == "jpg" }).sorted(by: { $0.path < $1.path }) {
            try await r.open(Data(contentsOf: f), f.lastPathComponent); try await r.ready()
            let clock = ContinuousClock(), t = clock.now
            _ = await r.s.addFound("subject"); await r.s.settled()
            let mine = try await r.file(.mask), old = Shot(px: try decode(Data(contentsOf: dir.appending(path: "\(f.lastPathComponent).old.png")), "o.png"))
            try encode(pixels: [UInt8](mine.px.rgba), w: mine.px.w, h: mine.px.h, type: "public.png", quality: 1).write(to: dir.appending(path: "\(f.lastPathComponent).new.png"))
            var both = 0.0, any = 0.0
            for i in stride(from: 0, to: min(mine.px.rgba.count, old.px.rgba.count), by: 4) { let a = mine.px.rgba[i], b = old.px.rgba[i]; both += Double(min(a, b)); any += Double(max(a, b)) }
            print(String(format: "SUB %.4f", any > 0 ? both / any : 1), f.lastPathComponent, clock.now - t); #expect(any == 0 || both / any > (f.lastPathComponent == "flower.jpg" ? 0.88 : 0.95), "\(f.lastPathComponent)")
        }
    }
}
