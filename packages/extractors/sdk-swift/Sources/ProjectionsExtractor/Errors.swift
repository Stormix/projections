/// An error that wraps another, its cause: a failure's summary and the run's log follow the chain through it. The SDK's
/// own errors are chained, and so is Foundation's `NSError` with an underlying error.
public protocol ChainedError: Error {
    /// The error this one wraps, if any.
    var underlyingError: (any Error)? { get }
}

/// A protocol error, in the shared words every SDK says it with: a request that isn't one, an extraction that isn't
/// well formed, an anchor outside the project.
public struct ProtocolError: Error, Hashable, Sendable {
    /// What is wrong, in the shared words.
    public let message: String

    /// The error `message` says.
    public init(_ message: String) {
        self.message = message
    }
}

extension ProtocolError: CustomStringConvertible {
    public var description: String {
        message
    }
}

/// The extractor's failure, in its own words: throw ``Extractor/fail(_:first:)``'s, and the entry point writes the
/// failure report with its summary and first error, shared beyond the run's log.
public struct ExtractorFailure: Error, Hashable, Sendable {
    /// Why the extractor failed, in its author's words.
    public let summary: String
    /// The first error it found, if any.
    public let first: Diagnostic?

    init(summary: String, first: Diagnostic?) {
        self.summary = summary
        self.first = first
    }
}

extension ExtractorFailure: CustomStringConvertible {
    public var description: String {
        guard let first else { return summary }
        return "\(summary): \(first)"
    }
}

/// A stage of a ``Pipeline`` that failed: which stage, and the error it threw.
public struct StageError: ChainedError, @unchecked Sendable {
    /// The stage's name.
    public let stage: String
    /// The error the stage threw.
    public let error: any Error

    public var underlyingError: (any Error)? {
        error
    }
}

extension StageError: CustomStringConvertible {
    public var description: String {
        "The stage `\(stage)` failed: \(Failures.message(of: error))"
    }
}
