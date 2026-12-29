import Foundation
import Testing

@testable import ProjectionsExtractor

@Suite(.watched) struct SubjectTests {
    /// A revision on disk holding `files`, and a request for it.
    func revision(_ files: [String], extra: JSONObject = [:]) throws -> (Request, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        for file in files {
            let path = root.appendingPathComponent(file)
            try FileManager.default.createDirectory(
                at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
            #if os(Windows)
                try Data().write(to: path)
            #else
                // Named by its exact bytes: Foundation on macOS decomposes a name it writes.
                let descriptor = open(root.path + "/" + file, O_WRONLY | O_CREAT | O_EXCL, 0o644)
                guard descriptor >= 0 else {
                    throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
                }
                close(descriptor)
            #endif
        }
        return (try Request(data: request(root: root.path, extra: extra)), root)
    }

    @Test func trimsAnAnchorsPrefixByBytes() throws {
        let (request, root) = try revision(["\u{301}file.swift"])
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(try request.subjectExists("./\u{301}file.swift"))
    }

    @Test func listsFilesInByteOrderAndTellsCanonicallyEquivalentNamesApart() throws {
        let (request, root) = try revision(["b.txt", "a/\u{E9}.txt", "A.txt"])
        defer { try? FileManager.default.removeItem(at: root) }
        // Byte for byte: String equality would take a decomposed name for the composed one.
        let listed = try request.files().map { Array($0.utf8) }
        #expect(listed == ["A.txt", "a/\u{E9}.txt", "b.txt"].map { Array($0.utf8) })
        #expect(try request.subjectExists("a"))
        #expect(try request.subjectMatches("**/*.txt"))
        #expect(try !request.subjectExists("a/e\u{301}.txt"))
        let finished = try request.finish(Extraction())
        #expect(finished.presence == .present)
        #expect(finished.missingInputs == nil)
    }

    #if os(Linux)
        @Test func listsNoNameGitWroteThatIsntUTF8() throws {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: root) }
            _ = try RevisionFiles.git(["init", "-q"], in: root.path)
            // `a` and the byte 0xFF, which Git lists, and the ignored `a\u{FFFD}` a lossy decoding would take it for.
            try Data("a\u{FFFD}\n".utf8).write(to: root.appendingPathComponent(".gitignore"))
            try Data().write(to: root.appendingPathComponent("a\u{FFFD}"))
            let invalid =
                root.path.utf8CString.dropLast() + [CChar(bitPattern: 0x2F), 0x61, CChar(bitPattern: 0xFF), 0]
            let descriptor = invalid.withUnsafeBufferPointer {
                open($0.baseAddress!, O_WRONLY | O_CREAT | O_EXCL, 0o644)
            }
            #expect(descriptor >= 0)
            close(descriptor)
            #expect(try RevisionFiles.gitListed(root.path) == [".gitignore"])
        }
    #endif

    @Test func reportsAnAbsentSubjectAndRefusesItsItems() throws {
        let (request, root) = try revision(["README.md"])
        defer { try? FileManager.default.removeItem(at: root) }
        #expect(try !request.subjectMatches("*.swift"))
        #expect(try request.finish(Extraction()).missingInputs == ["*.swift"])
        #expect(throws: ProtocolError.self) {
            try request.finish(Extraction(entities: [Entity(id: "a", kind: "k", label: "A")]))
        }
    }

    @Test func matchesGlobsInTimeLinearInThePath() {
        let glob = String(repeating: "*a", count: 40) + "b"
        let path = Array(String(repeating: "a", count: 4000).utf8)
        let started = Date()
        #expect(ScopeGlob.matcher(glob)?(path) == false)
        #expect(!AnchorGlob(glob).matches(String(repeating: "a", count: 4000)))
        #expect(Date().timeIntervalSince(started) < 10)
    }

    @Test func matchesAGlobOfManyDoubleStarsInARow() {
        let glob = String(repeating: "**", count: 200_000) + "/a"
        #expect(AnchorGlob(glob).matches("x/y/a"))
        #expect(!AnchorGlob(glob).matches("x/y/b"))
    }

    @Test func matchesDeeplyNestedAlternativesAsTheRunnersMatcherDoes() {
        // Alternatives that write nothing, nested however deeply, are left out, without a deep tree or a deep stack.
        let depth = 200_000
        let empty = String(repeating: "{", count: depth) + String(repeating: "}", count: depth) + "x"
        let elapsed = ContinuousClock().measure {
            #expect(ScopeGlob.withinDeclared([empty], "x"))
            #expect(!ScopeGlob.withinDeclared([empty], "y"))
        }
        // Not a timing test: this takes well under a second in a debug build, but a shared runner's time varies. The
        // bound only catches a blow-up: rescanning each group's emptiness, quadratic in the depth, would take minutes.
        #expect(elapsed < .seconds(30))
        // Ones that write something compile 124 deep, as the runner's do; one deeper matches only itself, as a path.
        let nested = { (depth: Int) in
            String(repeating: "{a,", count: depth) + "x" + String(repeating: "}", count: depth)
        }
        #expect(ScopeGlob.withinDeclared([nested(124)], "a"))
        #expect(ScopeGlob.withinDeclared([nested(124)], "x"))
        #expect(ScopeGlob.matcher(nested(125)) == nil)
        #expect(!ScopeGlob.withinDeclared([nested(125)], "a"))
        #expect(ScopeGlob.withinDeclared([nested(125)], nested(125)))
    }

    @Test func takesTheRepositorysRootAsAScopeHoldingEveryPath() {
        #expect(Subject.inScope([""], "a/b.txt"))
        #expect(Subject.inScope(["a"], "a/b.txt"))
        #expect(!Subject.inScope(["a"], "ab/c.txt"))
    }

    @Test func refusesAnAnchorOutsideTheProject() throws {
        // A separator followed by a combining mark is one character to Swift, but still a separator to the file system.
        for anchor in ["/etc", "../x", "a/../../b", " ", "../\u{301}x"] {
            #expect(throws: ProtocolError.self, "\(anchor)") { try Subject.anchorName(anchor, glob: false) }
        }
        #expect(try Subject.anchorName("./a/", glob: false) == "a")
        #expect(try Subject.anchorName(".", glob: false) == "")
    }

    @Test func namesWhatWindowsCannotCreate() {
        for name in ["a/CON.txt", "lpt1", "a:b", "dot.", "COM\u{B9}.log", "tab\tname"] {
            #expect(WindowsNames.refused(name), "\(name)")
        }
        for name in ["console.txt", "COM10", "a/b.c"] {
            #expect(!WindowsNames.refused(name), "\(name)")
        }
    }
}
