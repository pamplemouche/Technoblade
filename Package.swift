// swift-tools-version: 5.9
import PackageDescription

// Sur macOS, TechnoApp utilise le vrai SwiftUI. Sur Linux, il compile les mêmes
// sources contre SwiftUIShim : la CI vérifie ainsi la compilation des vues.
#if os(Linux)
let technoAppDependencies: [Target.Dependency] = ["TechnoCore", "SwiftUIShim"]
#else
let technoAppDependencies: [Target.Dependency] = ["TechnoCore"]
#endif

let package = Package(
    name: "TechnoBlade",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .library(name: "TechnoCore", targets: ["TechnoCore"]),
        .executable(name: "TechnoBlade", targets: ["TechnoApp"]),
        .executable(name: "technoblade", targets: ["TechnoHeadless"]),
    ],
    targets: [
        .systemLibrary(name: "CZlib", path: "Sources/CZlib"),
        .target(
            name: "TechnoCore",
            dependencies: ["CZlib"],
            resources: [.process("Resources")]
        ),
        .executableTarget(
            name: "TechnoApp",
            dependencies: technoAppDependencies
        ),
        .target(
            name: "SwiftUIShim"
        ),
        .executableTarget(
            name: "TechnoHeadless",
            dependencies: ["TechnoCore"]
        ),
        .testTarget(
            name: "TechnoCoreTests",
            dependencies: ["TechnoCore"]
        ),
    ]
)
