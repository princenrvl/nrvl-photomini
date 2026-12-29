// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PhotoMini",
    platforms: [.macOS(.v15)],
    targets: [
        .target(name: "PhotoCore", swiftSettings: [.swiftLanguageMode(.v5), .unsafeFlags(["-O"])]),
        .executableTarget(name: "PhotoMini", dependencies: ["PhotoCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "PhotoCoreTests", dependencies: ["PhotoCore"], resources: [.copy("golden.json")], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "PhotoMiniTests", dependencies: ["PhotoMini", "PhotoCore"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
