// swift-tools-version:5.9
import PackageDescription

// DogEar's data layer for the iPhone, iPad and Mac apps: the server's API, the copy of
// everything kept on the device, and keeping the two in step. Plain Foundation, so it also
// builds and tests on Linux (against a real server in CI).
let package = Package(
    name: "DogEarKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "DogEarKit", targets: ["DogEarKit"])],
    targets: [
        // Apple platforms have SQLite built in; elsewhere it's the system's libsqlite3.
        .systemLibrary(name: "CSQLite", path: "Sources/CSQLite", pkgConfig: "sqlite3", providers: [.apt(["libsqlite3-dev"])]),
        .target(
            name: "DogEarKit",
            dependencies: [.target(name: "CSQLite", condition: .when(platforms: [.linux]))],
            path: "Sources/DogEarKit"
        ),
        .testTarget(name: "DogEarKitTests", dependencies: ["DogEarKit"], path: "Tests/DogEarKitTests"),
    ]
)
