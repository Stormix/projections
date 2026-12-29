import Foundation

/// A started process's exit, waited for on a semaphore its termination handler signals. `Process.waitUntilExit` spins
/// the calling thread's run loop instead, which on macOS can wait forever on a thread Swift concurrency runs, a test's
/// among them.
final class ProcessExit: @unchecked Sendable {
    private let exited = DispatchSemaphore(value: 0)

    /// Watches `process`, which mustn't have started yet.
    init(_ process: Process) {
        let exited = exited
        process.terminationHandler = { _ in exited.signal() }
    }

    /// Waits until the process has exited.
    func wait() {
        exited.wait()
    }
}
