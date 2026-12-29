import Foundation

#if canImport(Glibc)
    import Glibc
#elseif canImport(Musl)
    import Musl
#elseif canImport(Darwin)
    import Darwin
#elseif os(Windows)
    import WinSDK
#endif

/// Sizes the SDK uses that aren't the contract's (those are ``Contract``'s).
enum Limits {
    /// How much of stdin, or of a tool's pipe, is read at a time.
    static let readChunkBytes = 64 * 1024
    /// How many errors deep a failure's summary follows an error's causes.
    static let maxFailureCauses = 16
    /// The most characters a summary of an uncaught error keeps, as the other SDKs': one line someone reads.
    static let maxSummaryCharacters = 1000
    /// The most bytes a failure report holds, whatever the request's `result.maxBytes`: the runner reads no more of
    /// one (docs/contracts/extractor-result.md).
    static let maxReportBytes = 256 * 1024
    /// The longest type name a failure's summary says.
    static let maxTypeCharacters = 256
    /// What precedes the kept end of a longer output.
    static let omitted = "[earlier output omitted]\n"
    /// How much of a failed tool's output its description keeps, in bytes: with the extractor's context around it, it
    /// stays inside the 4,096 characters of an extractor's stderr that the runner shows.
    static let shownBytes = 3 * 1024
    /// A kibibyte, for sizes said to people.
    static let kibibyte = 1024
    /// A mebibyte, for sizes said to people.
    static let mebibyte = 1024 * 1024
}

/// Runs tools as children of the extractor process, without a shell. The runner supervises the extractor's whole
/// process tree and bounds it by the definition's `execution.timeoutMs`; a child stays in that tree, so the runner's
/// timeout and cancellation stop it with the extractor.
enum ToolRunner {
    /// Runs `tool` with `arguments` in `directory` with exactly `environment`, writing `input` to it. Stdout is bounded
    /// to `limit` bytes (at most ``Contract/maxStdout``): a tool that writes more fails, saying how much it wrote,
    /// counted up to ``Contract/maxStdout``, and that its command's own limit was `limit` when `extractionLimit` is set.
    /// Only the last ``Contract/maxStderr`` bytes of stderr are kept.
    static func run(
        _ tool: String,
        _ arguments: [String],
        directory: String,
        input: Data,
        environment: [String: String],
        limit: Int,
        extractionLimit: Int?
    ) throws -> ToolOutput {
        let bounded = max(0, min(limit, Contract.maxStdout))
        // By scalar: a NUL followed by a combining mark is one character to Swift, but still ends a C string.
        let nul = { (text: String) in text.unicodeScalars.contains("\0") }
        if tool.isEmpty || nul(tool) || arguments.contains(where: nul) {
            throw ProtocolError("Extractor command must be a nonempty argv without NULs")
        }
        // A name without a path is the tool's own PATH's to find, as every SDK finds it, never this process's.
        guard let program = ToolPath.resolved(tool, environment: environment, directory: directory) else {
            throw ToolError(tool: tool, reason: .notStarted)
        }
        ignoreBrokenPipes()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: program)
        process.arguments = arguments
        process.environment = environment
        process.currentDirectoryURL = URL(fileURLWithPath: directory, isDirectory: true)
        let stdin = Pipe()
        let stdout = Pipe()
        let stderr = Pipe()
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = stderr
        let ended = ProcessExit(process)
        do {
            try process.run()
        } catch {
            throw ToolError(tool: tool, reason: .notStarted, underlyingError: error)
        }
        // The child has its ends: this process keeps only its own, so each pipe ends when the child's does.
        try? stdin.fileHandleForReading.close()
        try? stdout.fileHandleForWriting.close()
        try? stderr.fileHandleForWriting.close()
        let pipes = DispatchGroup()
        let written = Collected()
        let tail = Collected()
        ToolRunner.thread(in: pipes) {
            // A tool that closed its stdin needs no more of it.
            try? stdin.fileHandleForWriting.write(contentsOf: input)
            try? stdin.fileHandleForWriting.close()
        }
        ToolRunner.thread(in: pipes) {
            read(stdout.fileHandleForReading, limit: bounded, into: written) {
                stop(process)
            }
        }
        ToolRunner.thread(in: pipes) {
            tail.store(ToolRunner.tail(stderr.fileHandleForReading, maximum: Contract.maxStderr))
        }
        pipes.wait()
        ended.wait()
        try? stdout.fileHandleForReading.close()
        try? stderr.fileHandleForReading.close()
        let (output, count) = written.taken()
        let diagnostic = tail.taken().bytes
        if count > bounded {
            throw ToolError(
                tool: tool,
                reason: .outputTooLarge(
                    limit: bounded, written: count <= Contract.maxStdout ? count : nil, extractionLimit: extractionLimit
                ),
                standardOutput: output,
                standardError: diagnostic
            )
        }
        switch process.terminationReason {
        case .uncaughtSignal:
            throw ToolError(
                tool: tool, reason: .stopped(signal: signalName(process.terminationStatus)), standardOutput: output,
                standardError: diagnostic)
        default:
            if process.terminationStatus != 0 {
                throw ToolError(
                    tool: tool, reason: .exited(code: process.terminationStatus), standardOutput: output,
                    standardError: diagnostic)
            }
        }
        guard let text = String(validating: output, as: UTF8.self) else {
            throw ToolError(tool: tool, reason: .outputNotUTF8, standardOutput: output, standardError: diagnostic)
        }
        return ToolOutput(standardOutput: text, standardError: String(decoding: diagnostic, as: UTF8.self))
    }

    /// Runs `work`, which blocks on a pipe, on a thread of its own in `group`. Not on a Dispatch queue: when every
    /// thread a queue may use is blocked waiting for such work, as Swift concurrency's are when they run tools at once
    /// on macOS, the queue never starts it.
    private static func thread(in group: DispatchGroup, _ work: @escaping @Sendable () -> Void) {
        group.enter()
        Thread {
            work()
            group.leave()
        }.start()
    }

    /// What a pipe's reader collected, handed from its thread.
    private final class Collected: @unchecked Sendable {
        private let lock = NSLock()
        private var bytes = Data()
        private var count = 0

        func store(_ bytes: Data, count: Int? = nil) {
            lock.withLock {
                self.bytes = bytes
                self.count = count ?? bytes.count
            }
        }

        func taken() -> (bytes: Data, count: Int) {
            lock.withLock { (bytes, count) }
        }
    }

    /// Reads `pipe` until it ends, keeping up to `limit` bytes and counting past it, until it passes
    /// ``Contract/maxStdout``, when `overflowed` stops the tool rather than wait on a full pipe.
    private static func read(_ pipe: FileHandle, limit: Int, into collected: Collected, overflowed: () -> Void) {
        var kept = Data()
        var count = 0
        while let chunk = try? pipe.read(upToCount: Limits.readChunkBytes), !chunk.isEmpty {
            count += chunk.count
            // What fits of the chunk that crosses the limit is kept too, so what's kept doesn't depend on how the pipe
            // chunked the output.
            if kept.count < limit {
                kept.append(chunk.prefix(limit - kept.count))
            }
            if count > Contract.maxStdout {
                overflowed()
                break
            }
        }
        collected.store(kept, count: count)
    }

    /// Stops `process`, which wrote past every limit.
    private static func stop(_ process: Process) {
        #if os(Windows)
            process.terminate()
        #else
            kill(process.processIdentifier, SIGKILL)
        #endif
    }

    /// Writing to a tool that stopped reading is an error to ignore, not a signal that ends the extractor.
    private static let brokenPipesIgnored: Void = {
        #if !os(Windows)
            signal(SIGPIPE, SIG_IGN)
        #endif
    }()

    private static func ignoreBrokenPipes() {
        _ = brokenPipesIgnored
    }

    /// The signal `number` as the platform names it (`SIGKILL`), or `signal 42`.
    static func signalName(_ number: Int32) -> String {
        #if os(Windows)
            return "signal \(number)"
        #else
            let names: [Int32: String] = [
                SIGHUP: "SIGHUP", SIGINT: "SIGINT", SIGQUIT: "SIGQUIT", SIGILL: "SIGILL", SIGTRAP: "SIGTRAP",
                SIGABRT: "SIGABRT", SIGBUS: "SIGBUS", SIGFPE: "SIGFPE", SIGKILL: "SIGKILL", SIGUSR1: "SIGUSR1",
                SIGSEGV: "SIGSEGV", SIGUSR2: "SIGUSR2", SIGPIPE: "SIGPIPE", SIGALRM: "SIGALRM", SIGTERM: "SIGTERM",
                SIGCHLD: "SIGCHLD", SIGCONT: "SIGCONT", SIGSTOP: "SIGSTOP", SIGTSTP: "SIGTSTP", SIGTTIN: "SIGTTIN",
                SIGTTOU: "SIGTTOU", SIGXCPU: "SIGXCPU", SIGXFSZ: "SIGXFSZ", SIGVTALRM: "SIGVTALRM", SIGPROF: "SIGPROF",
                SIGSYS: "SIGSYS",
            ]
            return names[number] ?? "signal \(number)"
        #endif
    }

    /// Everything `pipe` writes until it closes, keeping only its last `maximum` bytes, after ``Limits/omitted`` when it
    /// wrote more, from the start of a line: a line the cut falls inside is left out whole. A line that starts right at
    /// the cut is kept.
    static func tail(_ pipe: FileHandle, maximum: Int) -> Data {
        // One byte more than it keeps, to tell whether the cut falls between lines.
        var kept = Data()
        while let chunk = try? pipe.read(upToCount: Limits.readChunkBytes), !chunk.isEmpty {
            kept.append(chunk)
            if kept.count > maximum + 1 + Limits.readChunkBytes {
                kept = kept.suffix(maximum + 1)
            }
        }
        let bytes = [UInt8](kept)
        guard bytes.count > maximum else { return Data(bytes) }
        var from = bytes.count - maximum
        if bytes[from - 1] != UInt8(ascii: "\n") {
            from = bytes[from...].firstIndex(of: UInt8(ascii: "\n")).map { $0 + 1 } ?? bytes.count
        }
        return Data(Limits.omitted.utf8) + Data(bytes[from...])
    }

    /// The last `maximum` UTF-8 bytes of `text`, from the start of a line, after ``Limits/omitted`` when anything was
    /// left out: a line the cut falls inside is left out whole, since its end alone can hold what its start would have
    /// marked, such as a URL's password without its `://`. A character is never cut.
    static func end(_ text: String, _ maximum: Int) -> String {
        let bytes = Array(text.utf8)
        guard bytes.count > maximum else { return text }
        var start = bytes.count - maximum
        while start < bytes.count, bytes[start] & 0b1100_0000 == 0b1000_0000 {
            start += 1
        }
        var from = start
        if bytes[start - 1] != UInt8(ascii: "\n") {
            from = bytes[start...].firstIndex(of: UInt8(ascii: "\n")).map { $0 + 1 } ?? bytes.count
        }
        return Limits.omitted + String(decoding: bytes[from...], as: UTF8.self)
    }

    /// `bytes` for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`.
    static func size(_ bytes: Int) -> String {
        if bytes >= Limits.mebibyte, bytes % Limits.mebibyte == 0 {
            return "\(bytes / Limits.mebibyte) MiB"
        } else if bytes >= Limits.mebibyte {
            let tenths = (bytes * 10 + Limits.mebibyte / 2) / Limits.mebibyte
            return "\(tenths / 10).\(tenths % 10) MiB"
        } else if bytes >= Limits.kibibyte {
            return "\(bytes / Limits.kibibyte) KiB"
        } else {
            return "\(bytes) bytes"
        }
    }
}
