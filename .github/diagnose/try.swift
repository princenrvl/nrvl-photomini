import CoreML
let a = CommandLine.arguments, c = MLModelConfiguration()
c.computeUnits = a[3] == "cpu" ? .cpuOnly : .cpuAndGPU
if a[2] == "decoder" { c.functionName = "point" }
let m = try MLModel(contentsOf: URL(filePath: "\(a[1])/\(a[2]).mlmodelc"), configuration: c)
print("loaded", terminator: " "); fflush(stdout)
var x: [String: MLFeatureValue] = [:]
for (n, d) in m.modelDescription.inputDescriptionsByName {
    let v = try MLMultiArray(shape: d.multiArrayConstraint!.shape, dataType: .float32)
    v.withUnsafeMutableBytes { p, _ in _ = p.initializeMemory(as: UInt8.self, repeating: 0) }
    x[n] = MLFeatureValue(multiArray: v)
}
for _ in 0..<4 { let t = Date(); _ = try m.prediction(from: MLDictionaryFeatureProvider(dictionary: x)); print(String(format: "%.2f", Date().timeIntervalSince(t)), terminator: " "); fflush(stdout) }
print()
