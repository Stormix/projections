import Testing

@testable import ProjectionsExtractor
@testable import ProjectionsExtractorTesting

/// The extension harness's structural checks of declarations and missing inputs, each case naming its diagnostic.
@Suite(.watched) struct WellFormedTests {
    /// A pointer of `bytes` UTF-8 bytes, every segment below `/data/` an escaped `/`.
    static func escaped(_ bytes: Int) -> String {
        "/data/" + String(repeating: "~1", count: (bytes - 6) / 2) + String(repeating: "x", count: (bytes - 6) % 2)
    }

    static func extraction(_ volatile: [Volatile] = [], _ presentation: [Presentation] = []) -> Extraction {
        var extraction = Extraction()
        extraction.volatile = volatile.isEmpty ? nil : volatile
        extraction.presentation = presentation.isEmpty ? nil : presentation
        return extraction
    }

    /// An extraction that names `paths` as missing.
    static func missing(_ paths: [String]) -> Extraction {
        var extraction = Extraction()
        extraction.missingInputs = paths
        return extraction
    }

    /// The first problem the harness reports in `extraction`, without its common prefix, or nil when it accepts it.
    static func refusal(_ extraction: Extraction) -> String? {
        do {
            _ = try Preservation.compose(builtIn: { Extraction() }, extend: { extraction })
            return nil
        } catch {
            let message = (error as? PreservationError)?.message ?? "\(error)"
            let prefix = "Extraction is not well formed: "
            return message.hasPrefix(prefix) ? String(message.dropFirst(prefix.count)) : message
        }
    }

    static let pointer = "must be a pointer under /data/ of at most 1024 bytes"

    static let refused: [(Extraction, String)] = [
        (
            extraction([Volatile(path: "/data/summary", generated: true)]),
            "/volatile/0 is a generated value exactly when it has a basis"
        ),
        (extraction([Volatile(path: "/x")]), "/volatile/0/path \(pointer)"),
        (extraction([Volatile(path: "/data/a~2")]), "/volatile/0/path \(pointer)"),
        (extraction([Volatile(path: "/data/~*")]), "/volatile/0/path \(pointer)"),
        (extraction([Volatile(path: "/data/a~")]), "/volatile/0/path \(pointer)"),
        // 1,026 bytes, though 516 scalars; and one byte past the limit, every segment escaped.
        (
            extraction([Volatile(path: "/data/" + String(repeating: "\u{E9}", count: 510))]),
            "/volatile/0/path \(pointer)"
        ),
        (extraction([Volatile(path: escaped(1025))]), "/volatile/0/path \(pointer)"),
        (
            extraction([Volatile(path: "/data/s", generated: true, basis: "/x")]),
            "/volatile/0/basis \(pointer)"
        ),
        (
            extraction([Volatile(path: "/data/v", tolerance: Tolerance(spread: "/x"))]),
            "/volatile/0/tolerance/spread \(pointer)"
        ),
        (
            extraction([Volatile(path: "/data/a", tolerance: Tolerance(factor: 2))]),
            "/volatile/0/tolerance must have an absolute, relative or spread bound, and nothing else but a factor"
        ),
        (
            extraction([Volatile(kinds: ["a", "a"], path: "/data/x")]),
            "/volatile/0/kinds must be distinct nonblank kinds, at least one"
        ),
        (extraction([], [Presentation(field: "")]), "/presentation/0/field must be a nonblank data key"),
        // Missing inputs: their count, then each in turn, then that they are distinct.
        // The count comes first, before a blank entry.
        (missing([" "] + (0..<256).map { "file\($0)" }), "/missingInputs must be an array of at most 256 paths"),
        // Blank comes before length.
        (missing([String(repeating: " ", count: 1025)]), "/missingInputs/0 must be a nonblank path"),
        (
            missing(["a", "a", "b\u{0}c"]),
            "/missingInputs/2 must be a path of at most 1024 characters without NULs"
        ),
        (missing(["a", "a", " "]), "/missingInputs/2 must be a nonblank path"),
        (
            missing([String(repeating: "\u{E9}", count: 1025)]),
            "/missingInputs/0 must be a path of at most 1024 characters without NULs"
        ),
        // 1,025 astral scalars, though 2,050 UTF-16 units.
        (
            missing([String(repeating: "\u{1F600}", count: 1025)]),
            "/missingInputs/0 must be a path of at most 1024 characters without NULs"
        ),
        // 1,026 scalars, though 513 characters as Swift counts them.
        (
            missing([String(repeating: "e\u{301}", count: 513)]),
            "/missingInputs/0 must be a path of at most 1024 characters without NULs"
        ),
        (missing(["a", "b", "a"]), "/missingInputs must be distinct"),
    ]

    static let accepted: [Extraction] = [
        extraction([Volatile(path: "/data/~0rows/*", tolerance: Tolerance(spread: "/data/sd", factor: 2))]),
        extraction([], [Presentation(kinds: ["service"], field: "display")]),
        extraction([Volatile(path: escaped(1024))]),
        extraction([Volatile(path: "/data/")]),
        extraction([Volatile(path: "/data//\u{E9}")]),
        extraction([Volatile(path: "/data/~0*", tolerance: Tolerance(spread: "/data/~0*"))]),
        extraction([Volatile(path: "/data/summary", generated: true, basis: "/data/basis")]),
        missing((0..<256).map { "file\($0)" }),
        missing([String(repeating: "\u{E9}", count: 1024)]),
        missing([String(repeating: "\u{1F600}", count: 1024)]),
        missing([String(repeating: "e\u{301}", count: 512)]),
    ]

    @Test func refusesWhatTheSchemaRulesOutWithItsDiagnostic() {
        for (extraction, expected) in Self.refused {
            #expect(Self.refusal(extraction) == expected)
        }
    }

    @Test func acceptsWhatTheSchemaAllows() {
        for extraction in Self.accepted {
            #expect(Self.refusal(extraction) == nil, "\(extraction)")
        }
    }
}
