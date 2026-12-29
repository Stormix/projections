import Foundation

/// A tool to run in the runner's supervision, without a shell: ``Request/run(_:requireTrust:)`` runs it.
///
/// ```swift
/// let output = try request.run(ToolCommand("swift", ["package", "dump-package"], purpose: "Reading the package"))
/// ```
public struct ToolCommand: Hashable, Sendable {
    /// The program: a path, or a name found on the tool's own `PATH`.
    public var tool: String
    /// Its arguments, each passed as it is, never through a shell.
    public var arguments: [String]
    /// What the extractor is doing by running it, in your words: a failure's summary leads with it
    /// (`Reading the package failed: swift exited with exit code 1`), in either ``Summaries``. It is shared beyond the
    /// run's log: you are responsible for it holding no tool output and no secret. A blank one is none.
    public var purpose: String?
    /// Where it runs: the project's directory unless set.
    public var workingDirectory: String?
    /// What it reads on stdin.
    public var standardInput: Data
    /// Variables set over the tool's environment.
    public var environment: [String: String]
    /// The most it may write to stdout, below the extraction's limit (``Request/maxToolOutput``), which it is held to
    /// otherwise.
    public var maxStandardOutput: Int?

    /// The command running `tool` with `arguments`.
    public init(
        _ tool: String,
        _ arguments: [String] = [],
        purpose: String? = nil,
        workingDirectory: String? = nil,
        standardInput: Data = Data(),
        environment: [String: String] = [:],
        maxStandardOutput: Int? = nil
    ) {
        self.tool = tool
        self.arguments = arguments
        self.purpose = purpose
        self.workingDirectory = workingDirectory
        self.standardInput = standardInput
        self.environment = environment
        self.maxStandardOutput = maxStandardOutput
    }

    /// The purpose on one line, its whitespace runs single spaces; nil when it is blank.
    var purposeLine: String? {
        let line = (purpose ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return line.isEmpty ? nil : line
    }
}

/// What a tool wrote: all of its stdout, and the end of its stderr.
public struct ToolOutput: Hashable, Sendable {
    /// What it wrote to stdout, UTF-8.
    public let standardOutput: String
    /// The end of what it wrote to stderr, at most ``Contract/maxStderr`` bytes, after `[earlier output omitted]` when
    /// it wrote more.
    public let standardError: String
}

/// A tool that couldn't run to a usable result: it didn't start, failed, was stopped by a signal, wrote more than the
/// extraction may read, or wrote stdout that isn't UTF-8. Its description says why, with the end of what the tool
/// wrote; a failure's summary says only which tool and how it ended.
public struct ToolError: ChainedError, @unchecked Sendable {
    /// How the tool ended.
    public enum Reason: Hashable, Sendable {
        /// It didn't start: it doesn't exist, isn't executable, or its working directory is missing.
        case notStarted
        /// It exited with a status other than 0.
        case exited(code: Int32)
        /// A signal stopped it, named as the platform names it (`SIGKILL`).
        case stopped(signal: String)
        /// It wrote more to stdout than it may: `written` bytes (nil past ``Contract/maxStdout``) over `limit`, its
        /// command's own when `extractionLimit`, the extraction's, is above it.
        case outputTooLarge(limit: Int, written: Int?, extractionLimit: Int?)
        /// Its stdout isn't UTF-8.
        case outputNotUTF8
    }

    /// The tool, as the command named it.
    public let tool: String
    /// How it ended.
    public let reason: Reason
    /// What the extractor was doing, as the command's purpose said it, on one line; nil when it said nothing.
    public internal(set) var purpose: String?
    /// What it wrote to stdout, up to the limit it was held to.
    public let standardOutput: Data
    /// The end of what it wrote to stderr, as ``ToolOutput/standardError`` keeps it.
    public let standardError: Data
    /// Why it didn't start, when the platform said.
    public let underlyingError: (any Error)?

    init(
        tool: String,
        reason: Reason,
        standardOutput: Data = Data(),
        standardError: Data = Data(),
        underlyingError: (any Error)? = nil
    ) {
        self.tool = tool
        self.reason = reason
        self.standardOutput = standardOutput
        self.standardError = standardError
        self.underlyingError = underlyingError
    }

    /// What the tool said about its failure: the end of its stderr or, for a tool that reports errors on stdout, of
    /// its stdout; its last 3 KiB, from the start of a line, so it fits the stderr the runner shows.
    public var said: String {
        // Stderr says nothing when it is blank, or is only the note that its end was kept.
        var said = String(decoding: standardError, as: UTF8.self)
        let rest = said.hasPrefix(Limits.omitted) ? String(said.dropFirst(Limits.omitted.count)) : said
        if rest.allSatisfy(\.isWhitespace) {
            let written = String(decoding: standardOutput, as: UTF8.self)
            if !written.allSatisfy(\.isWhitespace) {
                said = written
            }
        }
        return ToolRunner.end(String(said.drop { $0 == "\n" || $0 == "\r" }), Limits.shownBytes)
    }

    /// Which tool and how it ended, in the SDK's words alone: what a failure's summary says of it.
    var summary: String {
        switch reason {
        case .notStarted: "Could not start \(tool)"
        case .exited(let code): "\(tool) exited with exit code \(code)"
        case .stopped(let signal): "\(tool) was stopped by \(signal)"
        case .outputTooLarge(let limit, let written, let extractionLimit):
            ToolError.tooLarge(tool, limit: limit, written: written, extractionLimit: extractionLimit)
        case .outputNotUTF8: "\(tool) wrote stdout that isn't UTF-8"
        }
    }

    /// What `tool` writing `written` bytes, over `limit`, says: the command's own limit when that was the limit, below
    /// `extractionLimit`, else the definition's `execution.maxOutputBytes`.
    static func tooLarge(_ tool: String, limit: Int, written: Int?, extractionLimit: Int?) -> String {
        let max = ToolRunner.size(Contract.maxStdout)
        if let written, let extractionLimit {
            let held =
                "\(tool) wrote \(written) bytes (\(ToolRunner.size(written))) to stdout, more than the command's limit of "
                + "\(limit) bytes (\(ToolRunner.size(limit))), which its maxStandardOutput sets"
            if written <= extractionLimit {
                return held
                    + ": set maxStandardOutput to at least \(written) (it may be up to the extraction's limit of "
                    + "\(extractionLimit) bytes, \(ToolRunner.size(extractionLimit)))"
            }
            return held + ": set maxStandardOutput and execution.maxOutputBytes to at least \(written) "
                + "(execution.maxOutputBytes may be up to \(Contract.maxStdout), \(max))"
        } else if let written {
            return
                "\(tool) wrote \(written) bytes (\(ToolRunner.size(written))) to stdout, more than the extraction's limit "
                + "of \(limit) bytes (\(ToolRunner.size(limit))), which execution.maxOutputBytes sets: set "
                + "execution.maxOutputBytes to at least \(written) (it may be up to \(Contract.maxStdout), \(max))"
        } else {
            return "\(tool) wrote more than \(Contract.maxStdout) bytes (\(max)) to stdout, the most "
                + "execution.maxOutputBytes may allow: narrow what the projection extracts (its inputs or "
                + "execution.scope) or split it into several"
        }
    }
}

extension ToolError: CustomStringConvertible {
    /// Why the tool couldn't run, with what it said about it.
    public var description: String {
        switch reason {
        case .exited, .stopped: "\(summary): \(said)"
        default: summary
        }
    }
}
