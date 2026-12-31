// Runs the masking models. A photo is read once; the decoder answers each hover from what was seen.
import CoreML
import PhotoCore

struct Prompt { var points: [Point] = [], box: [Double]? } // fractions of the picture; the box is left, top, right, bottom
struct Guesses: Sendable { var masks: [[Float]], scores: [Double] }
/// A square picture with four bytes for each pixel, ready for a model.
struct Tile: Sendable { var rgba: [UInt8], w: Int, h: Int }

/// Every model on one chip. They open on first use.
private final class Models: @unchecked Sendable { // only used by one job at a time
    let chip: Brain.Chip
    private var open: [String: MLModel] = [:]
    init(_ chip: Brain.Chip) { self.chip = chip }
    func get(_ name: String) throws -> MLModel {
        if let m = open[name] { return m }
        let decoder = ["point", "both", "box"].contains(name)
        guard let url = Assets.url(decoder ? "decoder" : name, "mlmodelc") else { throw Trouble("a masking file is missing. Install PhotoMini again") }
        let c = MLModelConfiguration()
        c.computeUnits = chip == .cpu ? .cpuOnly : chip == .npu ? .cpuAndNeuralEngine : .cpuAndGPU
        #if arch(x86_64)
        // These two have weights in 4 or 8 bits. On an Intel Mac the graphics driver can stop the whole app over them.
        if ["end", "depth"].contains(name) { c.computeUnits = .cpuOnly }
        #endif
        c.functionName = decoder ? name : nil
        let m = try MLModel(contentsOf: url, configuration: c)
        open[name] = m
        return m
    }
}

/// One job at a time, in the order they came in.
actor Brain {
    enum Chip: String, CaseIterable, Sendable { case auto, npu, gpu, cpu }
    static let hasNPU = MLComputeDevice.allComputeDevices.contains { if case .neuralEngine = $0 { true } else { false } }
    /// The NPU compiler belongs to macOS, and one that gets stuck keeps a core busy until a restart. So the app only
    /// chooses the NPU by itself on systems where it was tested.
    static var prefersNPU: Bool { if #available(macOS 27, *) { hasNPU } else { false } }
    private var models = Models(.gpu), seen: [String: MLMultiArray]?
    var chip: Chip { models.chip }
    private let mean: [Float] = [0.485, 0.456, 0.406], deviation: [Float] = [0.229, 0.224, 0.225]

    func load(_ chip: Chip) throws {
        models = Models(chip); seen = nil
        for f in ["point", "both", "box"] { _ = try models.get(f) }
        // A real run proves the chip works and gets everything ready before the first photo.
        _ = try read(Tile(rgba: [UInt8](repeating: 128, count: 1024 * 1024 * 4), w: 1024, h: 1024))
    }
    /// The first time, macOS needs a minute or two to prepare the models for the NPU. Masking goes on meanwhile.
    func moveToNPU(if wanted: @escaping @Sendable @MainActor () -> Bool) async throws {
        let all = Models(.npu)
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            DispatchQueue.global(qos: .utility).async {
                done.resume(with: Swift.Result { for n in ["start", "strip", "end", "point", "both", "box", "depth", "parts"] { _ = try all.get(n) } })
            }
        }
        if await wanted() { models = all }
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
    private func run(_ name: String, _ x: [[String: MLMultiArray]]) throws -> [[String: MLMultiArray]] {
        do {
            let out = try models.get(name).predictions(fromBatch: MLArrayBatchProvider(array: x.map { try MLDictionaryFeatureProvider(dictionary: $0) }))
            return (0..<out.count).map { i in let f = out.features(at: i); return Dictionary(uniqueKeysWithValues: f.featureNames.map { ($0, f.featureValue(for: $0)!.multiArrayValue!) }) }
        } catch where models.chip == .npu {
            models = Models(.gpu) // the graphics chip takes over when the NPU fails
            return try run(name, x)
        }
    }
    private func run(_ name: String, _ x: [String: MLMultiArray]) throws -> [String: MLMultiArray] { try run(name, [x])[0] }
    /// The first stages look at small tiles only, so they run strip by strip. The NPU cannot be prepared for the photo as a whole.
    private func read(_ t: Tile) throws -> [String: MLMultiArray] {
        let start = try run("start", ["pixel_values": planes(t)]), strips = try run("strip", (0..<start.count).map { ["s": start["s\($0)"]!] })
        return try run("end", Dictionary(uniqueKeysWithValues: strips.enumerated().flatMap { i, s in s.map { ("\($0.key)\(i)", $0.value) } }))
    }
    private func decode(_ from: [String: MLMultiArray], _ p: Prompt) throws -> Guesses {
        var x = from
        if let q = p.points.first { x["input_points"] = try array([1, 1, 1, 2]) { $0[0] = Float(q.x * 1024); $0[1] = Float(q.y * 1024) } }
        if let b = p.box { x["input_boxes"] = try array([1, 1, 4]) { for i in 0..<4 { $0[i] = Float(b[i] * 1024) } } }
        let out = try run(p.box == nil ? "point" : p.points.isEmpty ? "box" : "both", x), masks = numbers(out["pred_masks"]!), n = LOGITS * LOGITS
        return Guesses(masks: (0..<3).map { Array(masks[$0 * n..<($0 + 1) * n]) }, scores: numbers(out["iou_scores"]!).map(Double.init))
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

    /// How near each part of the photo is, from 0 (far) to 1 (near).
    static let depthSize = 518
    func depth(_ t: Tile) throws -> [Float] {
        let v = numbers(try run("depth", ["pixel_values": planes(t)])["predicted_depth"]!), low = v.min()!, high = v.max()!, k = high > low ? high - low : 1
        return v.map { ($0 - low) / k }
    }
    /// Background, hair, body skin, face skin, clothes and accessories, as six maps of 0 to 1.
    static let partsSize = 256
    func parts(_ t: Tile) throws -> [[Float]] {
        let n = t.w * t.h, x = try array([1, t.h, t.w, 3]) { p in for i in 0..<n { for c in 0..<3 { p[i * 3 + c] = Float(t.rgba[i * 4 + c]) / 255 } } }
        let l = numbers(try run("parts", ["input_29": x])["Identity"]!)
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
