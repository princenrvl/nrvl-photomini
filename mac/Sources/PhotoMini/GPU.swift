// A small drawing canvas on the graphics chip. Layers are pictures that can be drawn on and drawn from.
import AppKit
import Metal
import MetalPerformanceShaders
import PhotoCore

/// Where photo pixels land: scaled, then moved.
struct Camera: Equatable {
    var sx, sy, x, y: Double
    init(_ s: Double, _ x: Double = 0, _ y: Double = 0) { sx = s; sy = s; self.x = x; self.y = y }
    init(sx: Double, sy: Double, x: Double = 0, y: Double = 0) { self.sx = sx; self.sy = sy; self.x = x; self.y = y }
    var s: Double { sx }
    func place(_ a: Area) -> Area { Area(x + a.x * sx, y + a.y * sy, a.w * sx, a.h * sy) }
    func place(_ p: Point) -> Point { Point(x + p.x * sx, y + p.y * sy) }
}

/// A picture that never changes once made: a photo, a mask, a healed spot.
final class Picture: @unchecked Sendable {
    let texture: MTLTexture
    let isMask: Bool // one byte for each pixel instead of four
    private var png: Data?
    var w: Int { texture.width }
    var h: Int { texture.height }
    init(_ texture: MTLTexture, isMask: Bool) { self.texture = texture; self.isMask = isMask }
    /// Compressed once, however often the project is saved.
    @MainActor func pngData() throws -> Data {
        if let png { return png }
        let made = try encode(pixels: GPU.shared.read(texture, isMask: isMask), w: w, h: h, type: "public.png", quality: 1)
        png = made
        return made
    }
}
/// Something that can be drawn on. Its memory goes back to the pool when nobody uses it any more.
final class Layer {
    let texture: MTLTexture
    var w: Int { texture.width }
    var h: Int { texture.height }
    fileprivate init(_ texture: MTLTexture) { self.texture = texture }
    deinit { let t = texture; MainActor.assumeIsolated { GPU.shared.recycle(t) } }
}
enum Blend: CaseIterable { case over, cutOut, keep, within, invert, plus, replace }

struct Uniforms {
    var size = SIMD2<Float>(), o = SIMD2<Float>(), ux = SIMD2<Float>(1, 0), uy = SIMD2<Float>(0, 1)
    var uv = SIMD4<Float>(0, 0, 1, 1), colour = SIMD4<Float>(repeating: 1), a = SIMD4<Float>(), b = SIMD4<Float>(), c = SIMD4<Float>(), d = SIMD4<Float>()
}

@MainActor final class GPU {
    static let shared = GPU()
    let device: MTLDevice, queue: MTLCommandQueue
    private let library: MTLLibrary
    private var pipelines: [String: MTLRenderPipelineState] = [:]
    private var commands: MTLCommandBuffer?, encoder: MTLRenderCommandEncoder?, target: MTLTexture?
    private var pool: [MTLTexture] = []
    private let storage: MTLStorageMode
    /// Whether a one-byte mask can be read as white. Old graphics chips stop the app when asked to, so they get four bytes.
    var thinMasks: Bool
    var name: String { device.name }

    private init() {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { fatalError("This Mac has no Metal graphics") }
        self.device = device; self.queue = queue
        storage = device.hasUnifiedMemory ? .shared : .managed
        thinMasks = device.supportsFamily(.mac2) || device.supportsFamily(.apple2)
        library = try! device.makeLibrary(source: shaderSource, options: nil)
    }

    // ---------- Memory ----------
    func layer(_ w: Int, _ h: Int) -> Layer {
        let w = max(1, min(16384, w)), h = max(1, min(16384, h)), l: Layer
        if let i = pool.lastIndex(where: { $0.width == w && $0.height == h }) { l = Layer(pool.remove(at: i)) } else {
            let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: w, height: h, mipmapped: false)
            d.usage = [.renderTarget, .shaderRead, .shaderWrite]; d.storageMode = storage
            l = Layer(device.makeTexture(descriptor: d)!)
        }
        clear(l)
        return l
    }
    fileprivate func recycle(_ t: MTLTexture) {
        pool.append(t)
        while pool.count > 24 || pool.reduce(0, { $0 + $1.width * $1.height }) > 60_000_000 { pool.removeFirst() }
    }
    /// Full-size layers of an export are too big to keep around.
    func forget() { flush(); pool = [] }

    /// Four bytes for each pixel, colours premultiplied by how solid they are.
    func picture(_ rgba: some ContiguousBytes, _ w: Int, _ h: Int) -> Picture { rgba.withUnsafeBytes { upload($0.baseAddress!, w, h, stride: w * 4, isMask: false) } }
    func mask(_ alpha: [Float], _ w: Int, _ h: Int) -> Picture { mask(alpha.map { UInt8(clamp($0) * 255) }, w, h) }
    func mask(_ bytes: [UInt8], _ w: Int, _ h: Int) -> Picture { bytes.withUnsafeBytes { upload($0.baseAddress!, w, h, stride: w, isMask: true) } }
    func upload(_ bytes: UnsafeRawPointer, _ w: Int, _ h: Int, stride: Int, isMask: Bool, small: Bool = true) -> Picture {
        if isMask && !thinMasks {
            var wide = [UInt8](repeating: 0, count: w * h * 4)
            for y in 0..<h { for x in 0..<w { let v = bytes.load(fromByteOffset: y * stride + x, as: UInt8.self), i = (y * w + x) * 4; wide[i] = v; wide[i + 1] = v; wide[i + 2] = v; wide[i + 3] = v } }
            return Picture(wide.withUnsafeBytes { upload($0.baseAddress!, w, h, stride: w * 4, isMask: false, small: small) }.texture, isMask: true)
        }
        let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: isMask ? .r8Unorm : .rgba8Unorm, width: w, height: h, mipmapped: small)
        d.usage = [.shaderRead, .renderTarget, .pixelFormatView]; d.storageMode = storage
        // A mask reads as white that is as solid as its one byte says.
        if isMask { d.swizzle = MTLTextureSwizzleChannels(red: .red, green: .red, blue: .red, alpha: .red); d.usage = .shaderRead }
        let t = device.makeTexture(descriptor: d)!
        t.replace(region: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0, withBytes: bytes, bytesPerRow: stride)
        if small && t.mipmapLevelCount > 1 { shrink(t) }
        return Picture(t, isMask: isMask)
    }
    /// Smaller copies of a picture, so that it stays smooth when it is drawn small.
    private func shrink(_ t: MTLTexture) { endPass(); let b = buffer().makeBlitCommandEncoder()!; b.generateMipmaps(for: t); b.endEncoding() }
    func freeze(_ l: Layer) -> Picture {
        endPass()
        let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: l.w, height: l.h, mipmapped: true)
        d.usage = [.shaderRead, .renderTarget]; d.storageMode = storage
        let t = device.makeTexture(descriptor: d)!, b = buffer().makeBlitCommandEncoder()!
        b.copy(from: l.texture, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(), sourceSize: MTLSize(width: l.w, height: l.h, depth: 1), to: t, destinationSlice: 0, destinationLevel: 0, destinationOrigin: MTLOrigin())
        if t.mipmapLevelCount > 1 { b.generateMipmaps(for: t) }
        b.endEncoding()
        return Picture(t, isMask: false)
    }
    func read(_ l: Layer) -> [UInt8] { read(l.texture, isMask: false) }
    func read(_ t: MTLTexture, isMask: Bool) -> [UInt8] {
        if isMask && t.pixelFormat == .rgba8Unorm { let p = read(t, isMask: false); return (0..<t.width * t.height).map { p[$0 * 4 + 3] } }
        endPass()
        if storage == .managed { let b = buffer().makeBlitCommandEncoder()!; b.synchronize(resource: t); b.endEncoding() }
        flush(wait: true)
        let row = t.width * (isMask ? 1 : 4)
        return [UInt8](unsafeUninitializedCapacity: row * t.height) { p, n in t.getBytes(p.baseAddress!, bytesPerRow: row, from: MTLRegionMake2D(0, 0, t.width, t.height), mipmapLevel: 0); n = row * t.height }
    }
    func alpha(_ l: Layer) -> [Float] { let p = read(l); return (0..<l.w * l.h).map { Float(p[$0 * 4 + 3]) / 255 } }

    // ---------- Commands ----------
    func buffer() -> MTLCommandBuffer { if commands == nil { commands = queue.makeCommandBuffer()! }; return commands! }
    func endPass() { encoder?.endEncoding(); encoder = nil; target = nil }
    func flush(wait: Bool = false) {
        endPass()
        let c = commands
        commands = nil
        c?.commit()
        if wait { c?.waitUntilCompleted() }
    }
    func present(_ l: Layer, on metal: CAMetalLayer) {
        guard let drawable = metal.nextDrawable() else { return flush() }
        run("blocks", on: drawable.texture, .replace, Uniforms(), [l.texture])
        endPass()
        if metal.presentsWithTransaction { let c = buffer(); commands = nil; c.commit(); c.waitUntilScheduled(); drawable.present() } else { buffer().present(drawable); flush() }
    }
    private func pipeline(_ name: String, _ blend: Blend, _ format: MTLPixelFormat) -> MTLRenderPipelineState {
        let key = "\(name) \(blend) \(format.rawValue)"
        if let p = pipelines[key] { return p }
        let d = MTLRenderPipelineDescriptor(), c = d.colorAttachments[0]!
        d.vertexFunction = library.makeFunction(name: "corner"); d.fragmentFunction = library.makeFunction(name: name)
        c.pixelFormat = format
        c.isBlendingEnabled = blend != .replace
        let (s, t): (MTLBlendFactor, MTLBlendFactor) = switch blend {
            case .over, .replace: (.one, .oneMinusSourceAlpha)
            case .cutOut: (.zero, .oneMinusSourceAlpha)
            case .keep: (.zero, .sourceAlpha)
            case .within: (.destinationAlpha, .zero)
            case .invert: (.oneMinusDestinationAlpha, .zero)
            case .plus: (.one, .one)
        }
        c.sourceRGBBlendFactor = s; c.sourceAlphaBlendFactor = s; c.destinationRGBBlendFactor = t; c.destinationAlphaBlendFactor = t
        let p = try! device.makeRenderPipelineState(descriptor: d)
        pipelines[key] = p
        return p
    }
    /// Runs one shader over a rectangle of `to`, all of it unless `at` says where.
    func run(_ shader: String, on to: MTLTexture, _ blend: Blend, _ uniforms: Uniforms, _ from: [MTLTexture], at: Area? = nil) {
        if encoder == nil || target !== to {
            endPass()
            let d = MTLRenderPassDescriptor()
            d.colorAttachments[0].texture = to; d.colorAttachments[0].loadAction = .load; d.colorAttachments[0].storeAction = .store
            encoder = buffer().makeRenderCommandEncoder(descriptor: d)!
            target = to
        }
        var u = uniforms
        let a = at ?? Area(0, 0, Double(to.width), Double(to.height))
        u.size = SIMD2(Float(to.width), Float(to.height)); u.o = SIMD2(Float(a.x), Float(a.y)); u.ux = SIMD2(Float(a.w), 0); u.uy = SIMD2(0, Float(a.h))
        let e = encoder!
        e.setRenderPipelineState(pipeline(shader, blend, to.pixelFormat))
        e.setVertexBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0); e.setFragmentBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0)
        for (i, t) in from.enumerated() { e.setFragmentTexture(t, index: i) }
        e.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
    }
    func clear(_ l: Layer) {
        endPass()
        let d = MTLRenderPassDescriptor()
        d.colorAttachments[0].texture = l.texture; d.colorAttachments[0].loadAction = .clear; d.colorAttachments[0].clearColor = MTLClearColor(); d.colorAttachments[0].storeAction = .store
        encoder = buffer().makeRenderCommandEncoder(descriptor: d)!
        target = l.texture
    }

    // ---------- Drawing ----------
    func draw(_ from: MTLTexture, on to: Layer, at: Area? = nil, part: Area = .whole, _ blend: Blend = .over, alpha: Double = 1, blocks: Bool = false) {
        var u = Uniforms()
        u.colour *= Float(alpha); u.uv = SIMD4(Float(part.x), Float(part.y), Float(part.w), Float(part.h))
        run(blocks ? "blocks" : "picture", on: to.texture, blend, u, [from], at: at)
    }
    func draw(_ from: Layer, on to: Layer, at: Area? = nil, _ blend: Blend = .over, alpha: Double = 1) {
        draw(from.texture, on: to, at: at, blend, alpha: alpha, blocks: at == nil && from.w == to.w && from.h == to.h)
    }
    func fill(_ to: Layer, _ colour: RGB, alpha: Double = 1, at: Area? = nil, _ blend: Blend = .over) {
        var u = Uniforms()
        u.colour = SIMD4(SIMD3<Float>(colour) * Float(alpha), Float(alpha))
        run("fill", on: to.texture, blend, u, [], at: at)
    }
    /// One shader from pictures to a new layer of the same size as the first.
    func made(_ shader: String, _ from: [MTLTexture], a: SIMD4<Float> = .zero, b: SIMD4<Float> = .zero, c: SIMD4<Float> = .zero, d: SIMD4<Float> = .zero, colour: SIMD4<Float> = .one) -> Layer {
        let to = layer(from[0].width, from[0].height)
        var u = Uniforms()
        u.a = a; u.b = b; u.c = c; u.d = d; u.colour = colour
        run(shader, on: to.texture, .replace, u, from)
        return to
    }
    /// A blurred copy. Whatever lies outside counts as see-through.
    func blurred(_ from: Layer, _ sigma: Double) -> Layer {
        if sigma < 0.05 { let l = layer(from.w, from.h); draw(from, on: l, .replace); return l }
        // A wide blur looks the same at a smaller size and takes far less work.
        var small = from, s = sigma, k = 1.0
        while s > 14 && min(small.w, small.h) > 8 {
            let half = layer((small.w + 1) / 2, (small.h + 1) / 2)
            draw(small.texture, on: half, at: Area(0, 0, Double(small.w) / 2, Double(small.h) / 2), .replace)
            small = half; s /= 2; k *= 2
        }
        let to = layer(small.w, small.h), blur = MPSImageGaussianBlur(device: device, sigma: Float(s))
        endPass()
        blur.edgeMode = .zero
        blur.encode(commandBuffer: buffer(), sourceTexture: small.texture, destinationTexture: to.texture)
        if small === from { return to }
        let full = layer(from.w, from.h)
        draw(to.texture, on: full, at: Area(0, 0, Double(small.w) * k, Double(small.h) * k), .replace)
        return full
    }
    /// Draws shapes with the processor and hands the result over as a mask. `at` is the part of the layer it covers.
    func raster(_ to: Layer, _ at: Area, _ camera: Camera, _ paint: (CGContext) -> Void) -> (Picture, Area)? {
        let x0 = max(0, Int(at.x.rounded(.down))), y0 = max(0, Int(at.y.rounded(.down))), x1 = min(to.w, Int(at.right.rounded(.up))), y1 = min(to.h, Int(at.bottom.rounded(.up))), w = x1 - x0, h = y1 - y0
        guard w > 0, h > 0, let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue) else { return nil }
        c.translateBy(x: 0, y: Double(h)); c.scaleBy(x: 1, y: -1)
        c.translateBy(x: camera.x - Double(x0), y: camera.y - Double(y0)); c.scaleBy(x: camera.sx, y: camera.sy)
        paint(c)
        return (upload(c.data!, w, h, stride: c.bytesPerRow, isMask: true, small: false), Area(Double(x0), Double(y0), Double(w), Double(h)))
    }
    private var tables: [(tone: Tone, texture: MTLTexture)] = []
    /// The colours of a tone as a table on the graphics chip. The last few are kept.
    func table(_ m: Tone) -> MTLTexture {
        var tone = m
        tone.sharpness = 0; tone.texture = 0; tone.dehaze = 0; tone.grain = 0; tone.blur = 0; tone.bokeh = 0; tone.solid = 0
        if let i = tables.firstIndex(where: { $0.tone == tone }) { let t = tables.remove(at: i); tables.append(t); return t.texture }
        let d = MTLTextureDescriptor()
        d.textureType = .type3D; d.pixelFormat = .rgba16Float; d.width = GRID; d.height = GRID; d.depth = GRID; d.usage = .shaderRead; d.storageMode = storage
        let t = device.makeTexture(descriptor: d)!, half = halves(bake(tone))
        half.withUnsafeBytes { t.replace(region: MTLRegionMake3D(0, 0, 0, GRID, GRID, GRID), mipmapLevel: 0, slice: 0, withBytes: $0.baseAddress!, bytesPerRow: GRID * 8, bytesPerImage: GRID * GRID * 8) }
        tables.append((tone, t))
        if tables.count > 80 { tables.removeFirst() }
        return t
    }
    private func halves(_ v: [Float]) -> [UInt16] { v.map(halfBits) }
}
/// Numbers in 16 bits, worked out by hand because Intel processors have no type for them in Swift.
private func halfBits(_ v: Float) -> UInt16 {
    let b = v.bitPattern, e = Int(b >> 23 & 255) - 112, sign = UInt16(b >> 16 & 0x8000)
    if e <= 0 { return e < -10 ? sign : sign | UInt16((b & 0x7fffff | 0x800000) >> UInt32(14 - e)) }
    return sign | UInt16(min(0x7bff, e << 10 | Int((b & 0x7fffff) >> 13)))
}
