// Runs the three models. The encoder reads a photo once; the decoder answers each hover from what it saw.
import CoreML
import PhotoCore

struct Prompt { var points: [Point] = [], box: [Double]? } // fractions of the picture; the box is left, top, right, bottom
struct Guesses: Sendable { var masks: [[Float]], scores: [Double] }
/// A square picture with four bytes for each pixel, ready for a model.
struct Tile: Sendable { var rgba: [UInt8], w: Int, h: Int }

/// One job at a time, in the order they came in.
actor Brain {
    enum Chip: String, CaseIterable, Sendable { case auto, gpu, cpu }
    private var encoder: MLModel?, decoders: [String: MLModel] = [:], extra: [String: MLModel] = [:], seen: MLFeatureProvider?, chip = Chip.gpu
    private let mean: [Float] = [0.485, 0.456, 0.406], deviation: [Float] = [0.229, 0.224, 0.225]

    private func open(_ name: String, _ function: String? = nil) throws -> MLModel {
        guard let url = Assets.url(name, "mlmodelc") else { throw Trouble("a masking file is missing. Install PhotoMini again") }
        let c = MLModelConfiguration()
        c.computeUnits = chip == .cpu ? .cpuOnly : .cpuAndGPU
        c.functionName = function
        return try MLModel(contentsOf: url, configuration: c)
    }
    func load(_ chip: Chip) throws {
        self.chip = chip
        encoder = nil; decoders = [:]; extra = [:]; seen = nil
        encoder = try open("encoder")
        for f in ["point", "both", "box"] { decoders[f] = try open("decoder", f) }
        // A real run proves the chip works and gets everything ready before the first photo.
        _ = try read(Tile(rgba: [UInt8](repeating: 128, count: 1024 * 1024 * 4), w: 1024, h: 1024))
    }
    private func array(_ shape: [Int], _ fill: (UnsafeMutableBufferPointer<Float>) -> Void) throws -> MLMultiArray {
        let a = try MLMultiArray(shape: shape.map(NSNumber.init), dataType: .float32)
        a.withUnsafeMutableBufferPointer(ofType: Float.self) { p, _ in fill(p) }
        return a
    }
    /// Colours as the models expect them: one plane for each of red, green and blue.
    private func planes(_ t: Tile) throws -> MLMultiArray {
        let n = t.w * t.h
        return try array([1, 3, t.h, t.w]) { p in
            t.rgba.withUnsafeBufferPointer { px in
                for c in 0..<3 {
                    let table = (0..<256).map { (Float($0) / 255 - mean[c]) / deviation[c] }
                    for i in 0..<n { p[c * n + i] = table[Int(px[i * 4 + c])] }
                }
            }
        }
    }
    private func numbers(_ a: MLMultiArray) -> [Float] {
        // Rows can be padded in memory, so they are copied one by one.
        let shape = a.shape.map(\.intValue), last = shape.last!, count = shape.reduce(1, *), strides = a.strides.map(\.intValue)
        return a.withUnsafeBufferPointer(ofType: Float.self) { p in
            [Float](unsafeUninitializedCapacity: count) { out, n in
                for row in 0..<count / last {
                    var rest = row, at = 0
                    for d in stride(from: shape.count - 2, through: 0, by: -1) { at += rest % shape[d] * strides[d]; rest /= shape[d] }
                    for i in 0..<last { out[row * last + i] = p[at + i * strides[shape.count - 1]] }
                }
                n = count
            }
        }
    }
    private func run(_ m: MLModel, _ x: [String: MLMultiArray]) throws -> MLFeatureProvider { try m.prediction(from: MLDictionaryFeatureProvider(dictionary: x)) }
    private func read(_ t: Tile) throws -> MLFeatureProvider {
        guard let encoder else { throw Trouble("smart masking is not ready") }
        return try run(encoder, ["pixel_values": planes(t)])
    }
    private func decode(_ from: MLFeatureProvider, _ p: Prompt) throws -> Guesses {
        var x = [String: MLMultiArray]()
        for (to, name) in [("image_embeddings_0", "image_embeddings_0"), ("image_embeddings_1", "image_embeddings_1"), ("image_embeddings_2", "image_embeddings_2")] { x[to] = from.featureValue(for: name)!.multiArrayValue! }
        if let q = p.points.first { x["input_points"] = try array([1, 1, 1, 2]) { $0[0] = Float(q.x * 1024); $0[1] = Float(q.y * 1024) } }
        if let b = p.box { x["input_boxes"] = try array([1, 1, 4]) { for i in 0..<4 { $0[i] = Float(b[i] * 1024) } } }
        guard let decoder = decoders[p.box == nil ? "point" : p.points.isEmpty ? "box" : "both"] else { throw Trouble("smart masking is not ready") }
        let out = try run(decoder, x), masks = numbers(out.featureValue(for: "pred_masks")!.multiArrayValue!), n = LOGITS * LOGITS
        return Guesses(masks: (0..<3).map { Array(masks[$0 * n..<($0 + 1) * n]) }, scores: numbers(out.featureValue(for: "iou_scores")!.multiArrayValue!).map(Double.init))
    }
    func look(_ t: Tile) throws { seen = nil; seen = try read(t) }
    func predict(_ p: Prompt) throws -> Guesses { guard let seen else { throw Trouble("smart masking is still reading the photo") }; return try decode(seen, p) }

    /// Second look at one object, close up. `coarse` is the hover mask cropped to the same region; the close-up only
    /// replaces it when both agree on what the object is.
    func refine(_ closeUp: Tile, _ detail: Tile, _ p: Prompt, coarse: [Float]) throws -> [Float] {
        let size = LOGITS, g = try decode(read(closeUp), p)
        let seed = p.points.first.map { Int($0.y * Double(size)) * size + Int($0.x * Double(size)) } ?? -1
        var best = coarse, agreement = 0.75
        for m in g.masks { let mask = cleanLogits(m, size, seed: seed), score = iou(mask, coarse); if score > agreement { best = mask; agreement = score } }
        let w = detail.w, h = detail.h
        return snapToEdges(toAlpha(resample(best, size, w, h)), grey(detail.rgba), w, h, max(2, round(half: Double(max(w, h)) / Double(size))))
    }

    /// The depth and person models start on first use, so opening a photo costs nothing extra.
    private func model(_ name: String) throws -> MLModel { if let m = extra[name] { return m }; let m = try open(name); extra[name] = m; return m }
    /// How near each part of the photo is, from 0 (far) to 1 (near).
    static let depthSize = 518
    func depth(_ t: Tile) throws -> [Float] {
        let v = numbers(try run(model("depth"), ["pixel_values": planes(t)]).featureValue(for: "predicted_depth")!.multiArrayValue!), low = v.min()!, high = v.max()!, k = high > low ? high - low : 1
        return v.map { ($0 - low) / k }
    }
    /// Background, hair, body skin, face skin, clothes and accessories, as six maps of 0 to 1.
    static let partsSize = 256
    func parts(_ t: Tile) throws -> [[Float]] {
        let n = t.w * t.h, x = try array([1, t.h, t.w, 3]) { p in for i in 0..<n { for c in 0..<3 { p[i * 3 + c] = Float(t.rgba[i * 4 + c]) / 255 } } }
        let l = numbers(try run(model("parts"), ["input_29": x]).featureValue(for: "Identity")!.multiArrayValue!)
        var maps = [[Float]](repeating: [Float](repeating: 0, count: n), count: 6)
        for i in 0..<n {
            var sum: Float = 0
            for k in 0..<6 { let v = exp(l[i * 6 + k]); maps[k][i] = v; sum += v }
            for k in 0..<6 { maps[k][i] /= sum }
        }
        return maps
    }
}
func grey(_ px: [UInt8]) -> [Float] { px.withUnsafeBufferPointer { p in (0..<p.count / 4).map { (Float(p[$0 * 4]) * 0.3 + Float(p[$0 * 4 + 1]) * 0.59 + Float(p[$0 * 4 + 2]) * 0.11) / 255 } } }
/// Slow pixel work, away from the screen.
func away<T: Sendable>(_ work: @escaping @Sendable () throws -> T) async throws -> T { try await Task.detached(priority: .userInitiated, operation: work).value }
