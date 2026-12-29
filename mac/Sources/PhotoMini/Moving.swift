// Turns a still picture and a map of nearness into gentle movement, and writes it as a video.
import AVFoundation
import PhotoCore

@MainActor final class Scene {
    let picture: Picture, near: Picture, w: Int, h: Int
    private let gpu = GPU.shared
    init(_ picture: Picture, _ near: Picture) { self.picture = picture; self.near = near; w = picture.w; h = picture.h }
    /// `t` runs from 0 to 1 and ends where it began, so the video loops without a jump.
    func draw(_ t: Double, _ kind: String, _ strength: Double, on to: MTLTexture) {
        let a = t * .pi * 2, k = strength / 100 * 0.05, m: (Double, Double, Double)
        switch kind { case "circle": m = (cos(a), sin(a) * 0.6, 0); case "push": m = (0, 0, (1 - cos(a)) / 2); default: m = (sin(a), 0, 0) }
        var u = Uniforms()
        u.a = SIMD4(Float(m.0 * k), Float(m.1 * k), Float(1 + k * 1.1 + m.2 * k * 3), 0)
        gpu.run("move", on: to, .replace, u, [picture.texture, near.texture])
    }
}
extension Studio {
    func openMoving() async {
        guard let p = photo else { return }
        let d = doc
        do {
            await settled()
            let near = try await busy("Measuring distance…") { try await self.depthOf(p) }
            guard photo === p, doc === d, let renderer else { return }
            let o = outSize, k = min(1, 1920 / Double(max(o.w, o.h))), w = max(2, round(half: Double(o.w) * k / 2) * 2), h = max(2, round(half: Double(o.h) * k / 2) * 2), kind = exportKind, swapped = [.colour, .gradient, .picture].contains(kind)
            let picture = gpu.freeze(renderer.still(w, h, swapped || kind == .blur ? kind : .photo, solid: true))
            // Nearness goes through the same crop and straightening as the photo. With a new background, the subject is what is near.
            var flat: Layer
            if swapped { flat = renderer.still(w, h, .mask, solid: false) } else {
                let map = Photo(image: gpu.picture(near.values.flatMap { [$0, $0, $0, 255] }, near.w, near.h), file: "near", source: Data()), s = Double(near.w) / p.w
                flat = Renderer(map, Doc { $0.level = d.level; $0.crop = d.crop.map { Area($0.x * s, $0.y * s, $0.w * s, $0.h * s) } }).still(w, h, .photo, solid: false)
            }
            // Near things grow by a hair, so their edges travel with them.
            let r = max(1, Double(max(w, h)) / 400)
            flat = gpu.made("lighter", [gpu.blurred(flat, r / 2).texture], a: SIMD4(Float(r), 0, 0, 0))
            scene = Scene(picture, gpu.freeze(flat))
            panel = .moving
        } catch { say("Could not make this photo move: \(error.localizedDescription)") }
    }
    func saveMoving() async {
        guard let scene, let photo, progress == nil else { return }
        stopFilming = false; progress = 0
        defer { progress = nil }
        let part = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: part) }
        do {
            try await film(scene, part)
            guard let file = await ask.save("\(photo.name)-moving.mp4", "mp4", in: .moviesDirectory) else { return }
            _ = try? FileManager.default.removeItem(at: file)
            try FileManager.default.moveItem(at: part, to: file)
            closeMoving()
            say("Video saved, \(weigh((try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)).", "Show file") { reveal(file) }
        } catch { if !stopFilming { say("Could not save the video: \(error.localizedDescription)") } }
    }
    func closeMoving() { stopFilming = true; panel = nil; scene = nil }
    private func film(_ scene: Scene, _ file: URL) async throws {
        let writer = try AVAssetWriter(outputURL: file, fileType: .mp4), rate = 30, count = Int(moveSeconds) * rate, w = scene.w, h = scene.h
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: w, AVVideoHeightKey: h, AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: min(24_000_000, max(4_000_000, w * h * 6))],
            AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2]])
        let feed = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h])
        input.expectsMediaDataInRealTime = false
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? Trouble("this Mac cannot make videos") }
        writer.startSession(atSourceTime: .zero)
        let c = gpu.layer(w, h)
        for i in 0..<count {
            if stopFilming { writer.cancelWriting(); throw Trouble("stopped") }
            while !input.isReadyForMoreMediaData { guard writer.status == .writing else { throw writer.error ?? Trouble("the recording stopped") }; try await Task.sleep(for: .milliseconds(5)) }
            scene.draw(Double(i) / Double(count), moveKind, moveStrength, on: c.texture)
            let px = gpu.read(c)
            var buffer: CVPixelBuffer?
            guard let pool = feed.pixelBufferPool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess, let buffer else { throw Trouble("there is not enough memory") }
            CVPixelBufferLockBaseAddress(buffer, [])
            let to = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self), row = CVPixelBufferGetBytesPerRow(buffer)
            for y in 0..<h { for x in 0..<w { let a = (y * w + x) * 4, b = y * row + x * 4; to[b] = px[a + 2]; to[b + 1] = px[a + 1]; to[b + 2] = px[a]; to[b + 3] = 255 } }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            guard feed.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: CMTimeScale(rate))) else { throw writer.error ?? Trouble("the recording stopped") }
            progress = Double(i) / Double(count)
            await Task.yield()
        }
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error ?? Trouble("the video came out empty") }
    }
}
