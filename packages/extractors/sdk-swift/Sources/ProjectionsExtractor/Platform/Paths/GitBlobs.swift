import Foundation

/// The blobs of a commit's tree, read on demand with one `git cat-file --batch` kept running, one read at a time, as
/// the Rust SDK reads them.
final class GitBlobs: @unchecked Sendable {
    private let tree: GitTree
    private let lock = NSLock()
    private var process: Process?
    private var input: FileHandle?
    private var output: FileHandle?
    private var buffer: [UInt8] = []

    init(_ tree: GitTree) {
        self.tree = tree
    }

    deinit {
        if let process, process.isRunning {
            process.terminate()
        }
    }

    /// The bytes of the regular file `relative` (repository-relative), at most `maxBytes`; a symbolic link is
    /// refused, as reads never follow one.
    func read(_ relative: String, maxBytes: Int) throws -> Data {
        guard let entry = tree.entries[ExactString(relative)] else {
            throw ExtractorInputError(message: "Cannot open extractor input \(relative)", path: relative)
        }
        guard entry.mode != GitTree.symlinkMode else {
            throw ExtractorInputError(message: "Not a regular file: \(relative)", path: relative)
        }
        do {
            return try lock.withLock { try blob(entry.blob, maxBytes) }
        } catch let error as ExtractorInputError {
            throw ExtractorInputError(
                message: "Cannot read extractor input \(relative): \(error.message)", path: relative)
        }
    }

    private func blob(_ id: String, _ maxBytes: Int) throws -> Data {
        try start()
        do {
            try input?.write(contentsOf: Data("\(id)\n".utf8))
        } catch {
            throw ExtractorInputError(message: "git cat-file ended", path: id)
        }
        let header = String(decoding: try line(), as: UTF8.self).split(separator: " ")
        guard header.count == 3, header[0] == id, header[1] == "blob", let size = Int(header[2]) else {
            throw ExtractorInputError(message: "Git object \(id) is missing from the tree \(tree.tree)", path: id)
        }
        if size > maxBytes {
            // Consumed and discarded as it arrives, so the next read stays in step without holding the blob.
            try skip(size + 1)
            throw ExtractorInputError(message: "exceeds \(maxBytes) bytes", path: id)
        }
        let data = try bytes(size + 1)
        guard data.last == UInt8(ascii: "\n") else {
            throw ExtractorInputError(message: "Truncated Git object \(id)", path: id)
        }
        return Data(data.dropLast())
    }

    /// The `git cat-file --batch` that reads blob IDs from its stdin, started when first needed.
    private func start() throws {
        guard process == nil else { return }
        guard let program = ToolPath.resolved("git", environment: ProcessInfo.processInfo.environment, directory: ".")
        else {
            throw ExtractorInputError(message: "Could not start git, which reading the revision needs", path: "")
        }
        // A batch that ends early fails the read writing to it, rather than ending the extractor by SIGPIPE.
        ToolRunner.ignoreBrokenPipes()
        let started = Process()
        started.executableURL = URL(fileURLWithPath: program)
        started.arguments = GitTree.arguments(tree.directory, ["cat-file", "--batch"])
        started.environment = GitTree.environment
        let stdin = Pipe()
        let stdout = Pipe()
        started.standardInput = stdin
        started.standardOutput = stdout
        started.standardError = FileHandle.nullDevice
        do {
            try started.run()
        } catch {
            throw ExtractorInputError(message: "Could not start git, which reading the revision needs", path: "")
        }
        process = started
        input = stdin.fileHandleForWriting
        output = stdout.fileHandleForReading
    }

    /// Reads more of the batch's output into the buffer, failing when it ended.
    private func fill() throws {
        // What the pipe holds now: reading a count would wait for that many bytes, past the end of a response.
        guard let chunk = output?.availableData, !chunk.isEmpty else {
            throw ExtractorInputError(message: "git cat-file ended", path: "")
        }
        buffer.append(contentsOf: chunk)
    }

    private func line() throws -> [UInt8] {
        while true {
            if let end = buffer.firstIndex(of: UInt8(ascii: "\n")) {
                let line = Array(buffer[..<end])
                buffer.removeSubrange(...end)
                return line
            }
            try fill()
        }
    }

    /// Discards the batch's next `count` bytes, holding no more of them than one read of the pipe.
    private func skip(_ count: Int) throws {
        var left = count
        while left > buffer.count {
            left -= buffer.count
            buffer.removeAll(keepingCapacity: true)
            try fill()
        }
        buffer.removeSubrange(..<left)
    }

    private func bytes(_ count: Int) throws -> [UInt8] {
        while buffer.count < count {
            try fill()
        }
        let taken = Array(buffer[..<count])
        buffer.removeSubrange(..<count)
        return taken
    }
}
