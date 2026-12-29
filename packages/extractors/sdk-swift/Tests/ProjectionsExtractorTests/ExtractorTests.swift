import Foundation
import Testing

@testable import ProjectionsExtractor

/// A request for the revision in `root`, a directory on disk.
func request(root: String = "/repo", definition: JSONObject = ["id": "test"], extra: JSONObject = [:]) -> Data {
    var request: JSONObject = [
        "protocolVersion": 0,
        "projection": ["id": "test", "definition": .object(definition)],
        "repository": [
            "mode": "materialized", "root": .string(root),
            "revision": [
                "kind": "commit", "ref": "HEAD", "commit": "0123456789abcdef0123456789abcdef01234567", "dirty": false,
            ],
        ],
        "capabilities": ["trusted": true, "network": false],
    ]
    for (name, value) in extra {
        request[name] = value
    }
    return Data(JSONValue.object(request).json.utf8)
}

struct SchemaError: Error, CustomStringConvertible {
    let description: String
}

@Suite(.watched) struct ExtractorTests {
    @Test func writesTheFinishedExtractionWithItsWarnings() throws {
        let run = Extractor.run(request: request()) { request in
            try request.warn(Diagnostic("Slow", path: "a.txt", line: 2))
            return Extraction(entities: [
                Entity(id: "b", kind: "k", label: "B"), Entity(id: "\u{FF61}", kind: "k", label: "C"),
                Entity(id: "\u{1F600}", kind: "k", label: "A"),
            ])
        }
        #expect(run.status == 0)
        let written = try JSONValue.parse(run.standardOutput).objectValue
        // UTF-16 code units: the astral character's high surrogate sorts before U+FF61.
        #expect(
            written?.array("entities")?.compactMap { $0.objectValue?.string("id") } == ["b", "\u{1F600}", "\u{FF61}"])
        #expect(written?["warnings"] == [["message": "Slow", "path": "a.txt", "line": 2]])
        #expect(run.standardError.contains("warning: a.txt:2: Slow"))
    }

    @Test func reportsAnErrorInItsOwnWordsAndLogsItWhole() throws {
        let run = Extractor.run(request: request()) { _ in
            throw SchemaError(description: "token s3cr3t rejected")
        }
        #expect(run.status == 1)
        let report = try JSONValue.parse(run.standardOutput).objectValue
        #expect(
            report?.object("failure")?.string("summary")
                == "The extractor failed with ProjectionsExtractorTests.SchemaError")
        #expect(run.standardError.contains("token s3cr3t rejected"))
    }

    @Test func sharesMessagesWhenAsked() throws {
        let run = Extractor.run(request: request(), summaries: .messages) { _ in
            throw StageError(stage: "read", error: SchemaError(description: "no tables"))
        }
        let report = try JSONValue.parse(run.standardOutput).objectValue
        #expect(report?.object("failure")?.string("summary") == "The stage `read` failed: no tables")
    }

    @Test func reportsTheFailureItSaid() throws {
        let run = Extractor.run(request: request()) { _ in
            throw Extractor.fail(
                "The build failed", first: Diagnostic("Missing name", path: "a.swift", line: 3, code: "E1"))
        }
        #expect(
            try JSONValue.parse(run.standardOutput)
                == [
                    "protocolVersion": 0,
                    "failure": [
                        "summary": "The build failed",
                        "first": ["message": "Missing name", "path": "a.swift", "line": 3, "code": "E1"],
                    ],
                ])
        #expect(Extractor.fail("  ").summary == #"Extractor.fail needs a summary, a nonempty string, not "  ""#)
    }

    @Test func refusesARequestItCannotRead() throws {
        let run = Extractor.run(request: Data("[]".utf8)) { _ in Extraction() }
        #expect(run.status == 1)
        #expect(run.standardError.contains(Messages.requestNotObject))
    }

    @Test func publishesToTheResultFileItsRequestNames() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("extraction.json").path
        let run = Extractor.run(request: request(extra: ["result": ["file": .string(file), "maxBytes": 1000]])) { _ in
            Extraction(entities: [Entity(id: "a", kind: "k", label: "A")])
        }
        #expect(run.status == 0)
        #expect(run.standardOutput.isEmpty)
        #expect(try FileManager.default.contentsOfDirectory(atPath: directory.path) == ["extraction.json"])
        #expect(
            try JSONValue.parse(Data(contentsOf: URL(fileURLWithPath: file))).objectValue?.array("entities")?.count == 1
        )
    }

    @Test func boundsAFailureReportByTheBytesTheRunnerReadsOfOne() throws {
        let failure = Extractor.fail(String(repeating: "word ", count: 600))
        let warnings = (0..<20).map { Diagnostic("warning \($0)") }
        #expect(
            Extractor.bounded(failure, warnings: warnings) == Extractor.bounded(failure, warnings: warnings, to: .max))
        for (maxBytes, warned) in [(10_000, true), (3_400, false)] {
            let report = try JSONValue.parse(Extractor.bounded(failure, warnings: warnings, to: maxBytes)).objectValue
            #expect(report?.object("failure")?.string("summary") == failure.summary)
            #expect((report?["warnings"] != nil) == warned)
        }
        let cut = try JSONValue.parse(Extractor.bounded(failure, warnings: warnings, to: 2_000)).objectValue
        #expect(cut?.object("failure")?.string("summary") == Failures.bounded(failure.summary))
        #expect(cut?["warnings"] == nil)
    }

    @Test func readsADiagnosticsPositionsFromOne() throws {
        #expect(try Diagnostic(json: ["message": "m", "line": 1, "column": 2]).column == 2)
        for position in ["line", "column"] {
            #expect(throws: ProtocolError.self, "\(position)") {
                try Diagnostic(json: .object(["message": "m", position: 0]))
            }
        }
    }

    @Test func needsADiagnosticsMessage() throws {
        for json: JSONValue in [" ", ["path": "a.swift"], .object(["message": .null]), ["message": "\t"]] {
            #expect(throws: ProtocolError.self, "\(json)") { try Diagnostic(json: json, label: "A warning") }
        }
    }

    @Test func boundsWhatItWritesToStderr() {
        let line = Failures.errorLine(String(repeating: "word ", count: 10_000) + "https://user:s3cr3t@host")
        #expect(line.utf8.count <= Contract.maxErrorBytes)
        #expect(!line.contains("s3cr3t"))
        #expect(line.hasSuffix("word"))
    }

    @Test func boundsASummaryBetweenWords() {
        let summary = Failures.bounded(String(repeating: "a", count: 998) + " https://user:s3cr3t@host")
        #expect(summary == String(repeating: "a", count: 998) + "\u{2026}")
    }
}

@Suite(.watched) struct PipelineTests {
    @Test func runsItsStagesInOrderAndNamesTheOneThatFailed() throws {
        var ran: [String] = []
        let pipeline = try Pipeline<[String]>([
            Stage("read") { $0.append("read") },
            Stage("draw") { _ in throw SchemaError(description: "broken") },
            Stage("never") { $0.append("never") },
        ])
        #expect {
            try pipeline.run(&ran)
        } throws: { error in
            (error as? StageError)?.stage == "draw"
        }
        #expect(ran == ["read"])
        #expect(
            Failures.summary(of: StageError(stage: "draw", error: SchemaError(description: "")), .sdk)
                == "The stage `draw` failed with ProjectionsExtractorTests.SchemaError")
    }
}
