// swift-tools-version: 5.9
import PackageDescription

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
            dependencies: ["TechnoCore"]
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
