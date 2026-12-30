import Foundation

/// The examined revision read from Git's object store, with nothing on disk (`repository.mode` `git-objects`): its
/// tree listed with `git ls-tree`, as the Rust SDK reads it (packages/extractors/sdk/src/source.rs).
struct GitTree: Sendable {
    /// A file of the tree: its mode and blob.
    struct Entry: Sendable {
        let mode: String
        let blob: String
    }

    /// The tree entries that are files: regular files, executables and symbolic links. A submodule's gitlink, or any
    /// other special entry, isn't one.
    private static let fileModes: Set<String> = ["100644", "100755", "120000"]
    /// A symbolic link's mode: listed, as Git lists it, but never read.
    static let symlinkMode = "120000"
    /// The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more).
    private static let objectIDDigits = 40

    /// The Git directory.
    let directory: String
    /// The tree's object ID.
    let tree: String
    /// Each file of the tree, by its repository-relative path.
    let entries: [ExactString: Entry]

    /// The tree `tree` in the Git directory `directory` (`repository.git`), listed.
    ///
    /// - Throws: ``ProtocolError`` when they don't name a tree, or Git can't list it.
    init(_ git: JSONObject?) throws {
        guard let tree = git?.string("tree"), tree.count >= GitTree.objectIDDigits, tree.allSatisfy(\.isHexDigit) else {
            throw ProtocolError("repository.git.tree must be a Git object ID")
        }
        guard let directory = git?.string("directory"), !directory.isEmpty else {
            throw ProtocolError("A git-objects request names no repository.git.directory")
        }
        self.directory = directory
        self.tree = tree
        let output = try GitTree.git(directory, ["ls-tree", "-r", "-z", "--full-tree", tree])
        guard let listing = String(validating: output, as: UTF8.self) else {
            throw ProtocolError("Git tree paths are not UTF-8")
        }
        var entries: [ExactString: Entry] = [:]
        for line in listing.split(separator: "\0", omittingEmptySubsequences: true) {
            guard let tab = line.firstIndex(of: "\t") else { throw ProtocolError("Invalid Git tree entry") }
            let parts = line[..<tab].split(separator: " ")
            guard parts.count == 3 else { throw ProtocolError("Invalid Git tree entry") }
            let name = String(line[line.index(after: tab)...])
            let mode = String(parts[0])
            guard parts[1] == "blob", GitTree.fileModes.contains(mode),
                !(ToolPath.windows && WindowsNames.refused(name))
            else {
                continue
            }
            entries[ExactString(name)] = Entry(mode: mode, blob: String(parts[2]))
        }
        self.entries = entries
    }

    /// The tree's files, repository-relative, in byte order.
    var files: [String] {
        entries.keys.map(\.value).sorted(by: Order.bytes)
    }

    /// Git's environment, configured as the runner configures it: no system or global configuration, replacement
    /// objects, optional locks, prompts or fetching of missing objects.
    static var environment: [String: String] {
        var environment = ProcessInfo.processInfo.environment
        environment["GIT_CONFIG_NOSYSTEM"] = "1"
        environment["GIT_CONFIG_GLOBAL"] = ToolPath.windows ? "NUL" : "/dev/null"
        environment["GIT_NO_REPLACE_OBJECTS"] = "1"
        environment["GIT_OPTIONAL_LOCKS"] = "0"
        environment["GIT_TERMINAL_PROMPT"] = "0"
        environment["GIT_NO_LAZY_FETCH"] = "1"
        return environment
    }

    /// Git's arguments for `arguments` in the Git directory `directory`: no pager, filesystem monitor or hooks.
    static func arguments(_ directory: String, _ arguments: [String]) -> [String] {
        ["--git-dir", directory, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"]
            + arguments
    }

    /// What Git writes to stdout for `arguments` in the Git directory `directory`; what it writes to stderr is the run's
    /// log, never the failure the extractor reports.
    private static func git(_ directory: String, _ arguments: [String]) throws -> Data {
        guard let program = ToolPath.resolved("git", environment: ProcessInfo.processInfo.environment, directory: ".")
        else {
            throw ProtocolError("Could not start git, which reading the revision needs")
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: program)
        process.arguments = GitTree.arguments(directory, arguments)
        process.environment = environment
        process.standardInput = FileHandle.nullDevice
        let output = Pipe()
        process.standardOutput = output
        let ended = ProcessExit(process)
        do {
            try process.run()
        } catch {
            throw ProtocolError("Could not start git, which reading the revision needs")
        }
        let data = output.fileHandleForReading.readDataToEndOfFile()
        ended.wait()
        guard process.terminationReason == .exit, process.terminationStatus == 0 else {
            throw ProtocolError("git exited with exit code \(process.terminationStatus)")
        }
        return data
    }
}

/// The names Windows can't give a file, which the runner skips there, and so does reading a Git tree.
enum WindowsNames {
    /// The characters Windows doesn't allow in a file's name.
    private static let forbidden: Set<Character> = ["<", ">", ":", "\"", "|", "?", "*", "\\"]
    private static let reserved: Set<String> = ["CON", "PRN", "AUX", "NUL"]
    private static let numbered: Set<String> = ["COM", "LPT"]
    private static let ports: Set<String> = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "\u{B9}", "\u{B2}", "\u{B3}"]

    /// Whether Windows can't create the file `name`: a character it doesn't allow, a trailing dot or space, or a
    /// reserved device name in one of its segments.
    static func refused(_ name: String) -> Bool {
        name.exactSplit(where: { $0 == "/" }).contains { segment in
            if segment.unicodeScalars.contains(where: { $0.value < 32 }) || segment.contains(where: forbidden.contains)
            {
                return true
            }
            if segment.hasSuffix(".") || segment.hasSuffix(" ") {
                return true
            }
            let first = segment.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false).first ?? ""
            let stem = String(first.reversed().drop { $0 == " " }.reversed()).uppercased()
            return reserved.contains(stem)
                || (numbered.contains(String(stem.prefix(3))) && ports.contains(String(stem.dropFirst(3))))
        }
    }
}
