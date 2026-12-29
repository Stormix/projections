import Foundation
import Testing

@testable import ProjectionsExtractor

@Suite(.watched) struct PathsTests {
    /// A revision on disk holding `files` (each with its own path as its text), listed by the runner as `listed`.
    func revision(
        _ files: [String], listed: [String]? = nil, scope: [String]? = nil, project: String = "",
        buildOutputs: [String]? = nil
    ) throws -> (Request, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        for file in files {
            let path = root.appendingPathComponent(file)
            try FileManager.default.createDirectory(
                at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(file.utf8).write(to: path)
        }
        let listing = root.appendingPathComponent(".listing.json")
        try Data(JSONValue.array((listed ?? files).map(JSONValue.string)).json.utf8).write(to: listing)
        var request = try JSONValue.parse(ProjectionsExtractorTests.request(root: root.path)).objectValue ?? [:]
        var repository = request.object("repository") ?? [:]
        repository["files"] = ["file": .string(listing.path)]
        repository["project"] = .string(project)
        if let buildOutputs {
            repository["buildOutputs"] = .array(buildOutputs.map(JSONValue.string))
        }
        if let scope {
            repository["scope"] = .array(scope.map(JSONValue.string))
        }
        request["repository"] = .object(repository)
        return (try Request(json: JSONValue.object(request).json), root)
    }

    @Test func joinsPathsWithoutLeavingTheRepository() throws {
        #expect(try RepositoryPaths.join("app", "../lib/./a.swift") == "lib/a.swift")
        #expect(try RepositoryPaths.normalize("a//b/./c") == "a/b/c")
        for path in ["../x", "/etc/passwd", "a/\0b", "/\u{301}etc/passwd", "a/\0\u{301}b"] {
            #expect(throws: ExtractorInputError.self, "\(path)") { try RepositoryPaths.join("", path) }
        }
        #expect(throws: ExtractorInputError.self) { try RepositoryPaths.join("app", "../../x") }
    }

    @Test func readsTheRevisionsOwnFiles() throws {
        let (request, root) = try revision(["a.txt", "src/b.txt", "ignored.txt"], listed: ["a.txt", "src/b.txt"])
        defer { try? FileManager.default.removeItem(at: root) }
        #if os(Windows)
            // A read from a revision on disk is refused on Windows, which has no no-follow open in Foundation.
            #expect(throws: ExtractorInputError.self) { try request.readText("src/b.txt") }
        #else
            #expect(try request.readText("src/b.txt") == "src/b.txt")
        #endif
        #expect(throws: ExtractorInputError.self) { try request.readText("ignored.txt") }
        #expect(throws: ExtractorInputError.self) { try request.readBytes("a.txt", maxBytes: 2) }
        #expect(try request.resolvePath("src").hasSuffix("src"))
        #expect(throws: ExtractorInputError.self) { try request.resolvePath("gone") }
        #expect(try request.resolvePath("gone", allowMissing: true).hasSuffix("gone"))
        #expect(try request.resolvePath(".") == root.path)
        try FileManager.default.removeItem(at: root)
        #expect(throws: ExtractorInputError.self) { try request.resolvePath(".") }
        #expect(throws: ExtractorInputError.self) { try request.resolvePath("") }
        #expect(try request.resolvePath(".", allowMissing: true) == root.path)
    }

    @Test func readsTheBuildOutputsTheDefinitionDeclaresWithinItsScope() throws {
        let (request, root) = try revision(
            ["a.txt", "dist/gen.txt", "other/out.txt"], listed: ["a.txt"], scope: ["a.txt", "dist"],
            buildOutputs: ["dist/gen.txt", "other/out.txt"])
        defer { try? FileManager.default.removeItem(at: root) }
        #if os(Windows)
            #expect(throws: ExtractorInputError.self) { try request.readText("dist/gen.txt") }
        #else
            #expect(try request.readText("dist/gen.txt") == "dist/gen.txt")
        #endif
        #expect(throws: ExtractorInputError.self) { try request.readText("other/out.txt") }
    }

    @Test func namesTheFileItRefusesAsTheExtractorGaveIt() throws {
        let (request, root) = try revision(["apps/api/a.txt"], project: "apps/api")
        defer { try? FileManager.default.removeItem(at: root) }
        let refused = #expect(throws: ExtractorInputError.self) { try request.readBytes("a.txt", maxBytes: 2) }
        #expect(refused?.path == "a.txt")
    }

    #if !os(Windows)
        @Test func resolvesTheRootOnlyWhenItIsADirectory() throws {
            let base = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: base) }
            let directory = base.appendingPathComponent("directory").path
            let file = base.appendingPathComponent("file").path
            let link = base.appendingPathComponent("link").path
            let dangling = base.appendingPathComponent("dangling").path
            try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
            try Data("x".utf8).write(to: URL(fileURLWithPath: file))
            try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: directory)
            try FileManager.default.createSymbolicLink(atPath: dangling, withDestinationPath: "gone")
            let resolve = { (root: String) in try RepositoryPaths.resolve(root, ".", allowMissing: false, given: ".") }
            #expect(try resolve(link) == link)
            #expect(throws: ExtractorInputError.self) { try resolve(file) }
            #expect(throws: ExtractorInputError.self) { try resolve(dangling) }
        }

        @Test func neverReadsThroughASymlink() throws {
            let (request, root) = try revision(["real/a.txt"], listed: ["real/a.txt", "link/a.txt", "file-link"])
            defer { try? FileManager.default.removeItem(at: root) }
            try FileManager.default.createSymbolicLink(
                atPath: root.appendingPathComponent("link").path, withDestinationPath: "real")
            try FileManager.default.createSymbolicLink(
                atPath: root.appendingPathComponent("file-link").path, withDestinationPath: "real/a.txt")
            #expect(throws: ExtractorInputError.self) { try request.readText("link/a.txt") }
            #expect(throws: ExtractorInputError.self) { try request.readText("file-link") }
            #expect(throws: ExtractorInputError.self) {
                try RepositoryPaths.readBeneath(root.path, "link/a.txt", maxBytes: 100)
            }
            // A separator followed by a combining mark is one character to Swift, but still a separator on disk: the
            // link before it is refused all the same.
            let marked = root.appendingPathComponent("real/\u{301}")
            try FileManager.default.createDirectory(at: marked, withIntermediateDirectories: true)
            try Data("x".utf8).write(to: marked.appendingPathComponent("a.txt"))
            #expect(throws: ExtractorInputError.self) {
                try RepositoryPaths.readBeneath(root.path, "link/\u{301}/a.txt", maxBytes: 100)
            }
            #expect(throws: ExtractorInputError.self) {
                try RepositoryPaths.resolve(root.path, "link/\u{301}/a.txt", allowMissing: false, given: "")
            }
        }
    #endif

    @Test func readsOnlyWithinTheDeclaredScope() throws {
        let (request, root) = try revision(["in/a.txt", "out/b.txt"], scope: ["in"])
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(try request.files() == ["in/a.txt"])
        #if !os(Windows)
            #expect(try request.readText("in/a.txt") == "in/a.txt")
        #endif
        #expect(throws: ExtractorInputError.self) { try request.readText("out/b.txt") }
    }

    @Test func readsAnyFileWithinAScopeOfTheRepositorysRoot() throws {
        let (request, root) = try revision(["in/a.txt", "out/b.txt"], scope: ["."])
        defer { try? FileManager.default.removeItem(at: root) }
        #if os(Windows)
            #expect(throws: ExtractorInputError.self) { try request.readText("out/b.txt") }
        #else
            #expect(try request.readText("out/b.txt") == "out/b.txt")
        #endif
    }

    @Test func readsACommitFromItsGitObjects() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(
            at: directory.appendingPathComponent("src"), withIntermediateDirectories: true)
        try Data("first".utf8).write(to: directory.appendingPathComponent("a.txt"))
        try Data(String(repeating: "x", count: 100_000).utf8).write(to: directory.appendingPathComponent("src/big.txt"))
        func git(_ arguments: [String]) throws -> String {
            let process = Process()
            let git =
                ToolPath.resolved("git", environment: ProcessInfo.processInfo.environment, directory: ".") ?? "git"
            process.executableURL = URL(fileURLWithPath: git)
            process.arguments = arguments
            process.currentDirectoryURL = directory
            let output = Pipe()
            process.standardOutput = output
            let ended = ProcessExit(process)
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            ended.wait()
            return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        _ = try git(["init", "-q"])
        _ = try git(["add", "-A"])
        let tree = try git(["write-tree"])
        let request = try Request(
            json: """
                {"protocolVersion":0,"projection":{"id":"t","definition":{"id":"t"}},
                "repository":{"mode":"git-objects","git":{"directory":\(JSONValue.string(directory.path + "/.git").json),"tree":"\(tree)"},
                "revision":{"kind":"commit","ref":"HEAD","commit":"\(tree)","dirty":false}},
                "capabilities":{"trusted":true,"network":false}}
                """)
        #expect(try request.files() == ["a.txt", "src/big.txt"])
        #expect(throws: ExtractorInputError.self) { try request.readBytes("src/big.txt", maxBytes: 10) }
        #expect(try request.readText("a.txt") == "first")
        #expect(try request.readBytes("src/big.txt").count == 100_000)
        #expect(throws: ExtractorInputError.self) { try request.readText("gone.txt") }
        #expect(throws: ProtocolError.self) { try request.root }
    }
}
