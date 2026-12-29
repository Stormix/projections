import Foundation

/// An extractor's entry point:
///
/// ```swift
/// import ProjectionsExtractor
///
/// @main
/// struct Files {
///     static func main() {
///         Extractor.run { request in
///             var extraction = Extraction()
///             for path in try request.files() {
///                 extraction.entities.append(Entity(id: "file:\(path)", kind: "file", label: path))
///             }
///             return extraction
///         }
///     }
/// }
/// ```
///
/// It reads the request on stdin, runs the extractor, and writes its extraction (finished: items checked and in order,
/// the subject's presence filled in, the warnings beside it) on stdout, or to the result file the request names. Every
/// error is a failure report, with the warnings so far: an ``ExtractorFailure`` (``fail(_:first:)``) as it says, any
/// other in the SDK's words alone (which stage failed, how a tool ``Request/run(_:requireTrust:)`` ran ended, or the
/// error's type), never its message, which can hold a tool's output or a secret. The whole error goes to stderr, the
/// run's log, and the extractor exits with status 1. **To share why, throw ``fail(_:first:)`` with a reason in your
/// own words**, keeping tool output and secrets out of it.
public enum Extractor {
    /// The status an extractor exits with when it fails.
    static let failed: Int32 = 1

    /// Runs `extract` as the extractor process, then exits with its status: 0, or 1 when it failed.
    ///
    /// - Parameter summaries: What a failure's summary shares of an error the extractor doesn't throw with
    ///   ``fail(_:first:)``: only the SDK's words by default.
    public static func run(summaries: Summaries = .sdk, _ extract: (Request) throws -> Extraction) -> Never {
        let status = run(
            summaries: summaries,
            read: Request.readStandardInput,
            standardOutput: { FileHandle.standardOutput.write($0) },
            standardError: { FileHandle.standardError.write(Data(($0 + "\n").utf8)) },
            extract
        )
        // What the extractor printed is flushed before it exits, after its document.
        fflush(nil)
        exit(status)
    }

    /// Runs `extract` as ``run(summaries:_:)`` does, on the request `request` holds, and returns what it wrote and the
    /// status it would exit with: to test an extractor, or to run one in a process that does more.
    public static func run(
        request: Data,
        summaries: Summaries = .sdk,
        _ extract: (Request) throws -> Extraction
    ) -> ExtractorRun {
        var standardOutput = Data()
        var standardError = ""
        let status = run(
            summaries: summaries,
            read: { try Request(data: request) },
            standardOutput: { standardOutput.append($0) },
            standardError: { standardError += $0 + "\n" },
            extract
        )
        return ExtractorRun(status: status, standardOutput: standardOutput, standardError: standardError)
    }

    private static func run(
        summaries: Summaries,
        read: () throws -> Request,
        standardOutput: @escaping (Data) -> Void,
        standardError: @escaping (String) -> Void,
        _ extract: (Request) throws -> Extraction
    ) -> Int32 {
        var request: Request?
        do {
            let read = try read()
            request = read
            read.log = standardError
            defer { read.log = Request.standardErrorLog }
            let finished = try read.finish(Request.document(try extract(read)))
            let document = read.encode(finished)
            let target = Publishing.target(read.json)
            if let target, document.count > target.maxBytes {
                // More than the runner reads: the extractor fails saying so instead, in the shared words.
                throw fail(
                    Words.say(
                        Messages.resultTooLarge, ["bytes": String(document.count), "maxBytes": String(target.maxBytes)])
                )
            }
            try Publishing.publish(document, to: target, standardOutput: standardOutput)
            return 0
        } catch {
            // A stage's failure arrives wrapped in its stage's; the report is the failure's, stderr says which stage.
            let failure = Failures.failure(in: error) ?? fail(Failures.summary(of: error, summaries))
            // Bounded by the runner's own limit for a report, never `result.maxBytes`: the runner reads a report up to
            // 256 KiB whatever the extraction's limit (docs/contracts/extractor-result.md), so one saying the extraction
            // was too large still fits under the smallest.
            let report = bounded(failure, warnings: request?.warnings ?? [])
            // A destination that can't take the report still leaves stderr to say why.
            try? Publishing.publish(report, to: Publishing.target(request?.json), standardOutput: standardOutput)
            standardError(Failures.errorLine(Failures.logged(error)))
            return failed
        }
    }

    /// The failure to throw when the extractor fails for `summary`, the first error it found being `first`:
    /// `throw Extractor.fail("The build failed with 2 errors", first: diagnostic)`.
    ///
    /// - Parameters:
    ///   - summary: Why, in your words: shared beyond the run's log, so keep tool output and secrets out of it.
    ///   - first: The first error it found, if any.
    public static func fail(_ summary: String, first: Diagnostic? = nil) -> ExtractorFailure {
        guard !summary.allSatisfy(\.isWhitespace) else {
            let said = Words.say(
                Messages.failNeedsSummary, ["function": "Extractor.fail", "summary": Words.quoted(summary)])
            return ExtractorFailure(summary: said, first: first)
        }
        return ExtractorFailure(summary: summary, first: first)
    }

    /// Writes `items` to stderr, the run's log, separated by spaces, on a line of their own: the way to write
    /// diagnostics, since stdout may be the extraction's. A warning to show with the projection is
    /// ``Request/warn(_:)-(Diagnostic)``'s, which reports it in the extraction.
    public static func log(_ items: Any...) {
        FileHandle.standardError.write(Data((items.map { "\($0)" }.joined(separator: " ") + "\n").utf8))
    }

    /// `extraction` checked and normalized as ``Request/finish(_:)-(Extraction)`` does, without what a request found of
    /// its subject: its `protocolVersion` and `schema`, its items in order of ID and each checked for its basic shape,
    /// no ID shared. Read an extraction with it to compare it as the runner reads it.
    ///
    /// - Throws: ``ProtocolError`` when it isn't a well-formed extraction.
    public static func normalize(_ extraction: Extraction) throws -> Extraction {
        try JSONValue.object(Normalization.normalized(Request.document(extraction))).decode()
    }

    /// The failure report for `failure` and `warnings`.
    /// The report of `failure` with `warnings`, within the bytes the runner reads of one
    /// (``Limits/maxReportBytes``), whatever the request's `result.maxBytes`: whole when it fits, else without the
    /// warnings, else its summary alone, cut as an uncaught error's is.
    static func bounded(_ failure: ExtractorFailure, warnings: [Diagnostic], to maxBytes: Int = Limits.maxReportBytes)
        -> Data
    {
        let encoded = { (failure: ExtractorFailure, warnings: [Diagnostic]) in
            Data(JSONValue.object(report(failure, warnings: warnings)).json.utf8)
        }
        let whole = encoded(failure, warnings)
        guard whole.count > maxBytes else { return whole }
        let alone = encoded(failure, [])
        guard alone.count > maxBytes else { return alone }
        return encoded(ExtractorFailure(summary: Failures.bounded(failure.summary), first: nil), [])
    }

    static func report(_ failure: ExtractorFailure, warnings: [Diagnostic]) -> JSONObject {
        var reported: JSONObject = ["summary": .string(failure.summary)]
        if let first = failure.first {
            reported["first"] = .object(first.json)
        }
        var report: JSONObject = [
            "protocolVersion": .number(JSONNumber(Contract.protocolVersion)),
            "failure": .object(reported),
        ]
        if !warnings.isEmpty {
            report["warnings"] = .array(warnings.map { .object($0.json) })
        }
        return report
    }
}

/// What an extractor ``Extractor/run(request:summaries:_:)`` ran wrote, and the status it would exit with.
public struct ExtractorRun: Hashable, Sendable {
    /// 0, or 1 when it failed.
    public let status: Int32
    /// What it wrote to stdout: its extraction or failure report, unless the request names a result file.
    public let standardOutput: Data
    /// What it wrote to stderr, the run's log: its warnings, and the whole error when it failed.
    public let standardError: String
}
