import Foundation
import Testing

/// A test still running after ``Watchdog/limit`` ends the run, naming it and, on macOS, where the package's code in
/// every thread waits, rather than holding CI until the job times out with nothing said. Each is said as an issue
/// Swift Testing records, which `tools test` reads.
struct Watched: SuiteTrait, TestTrait, TestScoping {
    var isRecursive: Bool { true }

    func provideScope(
        for test: Test, testCase: Test.Case?, performing function: @Sendable () async throws -> Void
    ) async throws {
        guard !test.isSuite else {
            return try await function()
        }
        let location = test.sourceLocation
        let started = Watchdog.shared.started(
            "Test \(test.name) recorded an issue at \(location.fileName):\(location.line):\(location.column)")
        defer { Watchdog.shared.ended(started) }
        try await function()
    }
}

extension Trait where Self == Watched {
    /// Ends the run when one of the suite's tests hangs.
    static var watched: Watched { Watched() }
}

final class Watchdog: @unchecked Sendable {
    static let shared = Watchdog()

    /// How long a test may run: each takes well under a second, so this is a hang.
    static let limit: TimeInterval = 120

    private let lock = NSLock()
    private var running: [UUID: (name: String, since: Date)] = [:]

    private init() {
        let thread = Thread { [unowned self] in
            while true {
                Thread.sleep(forTimeInterval: 5)
                self.check()
            }
        }
        thread.name = "Watchdog"
        thread.start()
    }

    func started(_ name: String) -> UUID {
        let id = UUID()
        lock.withLock { running[id] = (name, Date()) }
        return id
    }

    func ended(_ id: UUID) {
        _ = lock.withLock { running.removeValue(forKey: id) }
    }

    private func check() {
        let now = Date()
        let tests = lock.withLock { running.values.map { ($0.name, now.timeIntervalSince($0.since)) } }
        guard tests.contains(where: { $0.1 > Watchdog.limit }) else {
            return
        }
        var said = Watchdog.waits().map { "✘ Test watchdog recorded an issue at \($0.at):1: \($0.stack)" }
        said += tests.map { "✘ \($0.0): hung, running for \(Int($0.1)) s" }
        FileHandle.standardError.write(Data((said.joined(separator: "\n") + "\n").utf8))
        abort()
    }

    /// Where each thread that runs the package's code waits, by `sample`'s call graph on macOS: the innermost frame
    /// (a system call, say), then the package's frames that name a source line (`Tool.swift:97`), innermost first, at
    /// the innermost of those; none elsewhere.
    private static func waits() -> [(at: String, stack: String)] {
        #if os(macOS)
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("watchdog-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: file) }
            let sample = Process()
            sample.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
            sample.arguments = ["\(ProcessInfo.processInfo.processIdentifier)", "1", "-file", file.path]
            sample.standardOutput = FileHandle.nullDevice
            sample.standardError = FileHandle.nullDevice
            try? sample.run()
            sample.waitUntilExit()
            return stacks((try? String(contentsOf: file, encoding: .utf8)) ?? "")
        #else
            return []
        #endif
    }

    /// The threads that run the package's code in `sample`'s report `text`, as ``waits()`` says them.
    static func stacks(_ text: String) -> [(at: String, stack: String)] {
        var threads: [(innermost: String, frames: [(at: String, in: String)])] = []
        // The call graph alone: the summary after it names frames by no thread.
        let graph = text.components(separatedBy: "Total number in stack").first ?? ""
        for line in graph.split(separator: "\n") {
            let words = line.split(separator: " ")
            if words.count > 1, words[0].allSatisfy(\.isNumber), words[1].hasPrefix("Thread_") {
                threads.append(("", []))
                continue
            }
            guard !threads.isEmpty, let module = line.range(of: " (in ") else {
                continue
            }
            let function = line[..<module.lowerBound].drop { "+!:| 0123456789".contains($0) }
                .trimmingCharacters(in: .whitespaces)
            threads[threads.count - 1].innermost = function
            // The package's own frames, not the test runner's or this watchdog's.
            guard line[module.lowerBound...].hasPrefix(" (in ProjectionsExtractor"), let at = words.last,
                at.contains(".swift:"), !at.hasPrefix("@__swiftmacro"), !at.hasPrefix("test_entry_point"),
                !at.hasPrefix("Watchdog.swift")
            else {
                continue
            }
            threads[threads.count - 1].frames.append((String(at), function))
        }
        return threads.compactMap { thread in
            guard let innermost = thread.frames.last else {
                return nil
            }
            let frames = thread.frames.reversed().map { "\($0.in) (\($0.at))" }
            return (innermost.at, "a thread waits in \(thread.innermost) ← " + frames.joined(separator: " ← "))
        }
    }
}
