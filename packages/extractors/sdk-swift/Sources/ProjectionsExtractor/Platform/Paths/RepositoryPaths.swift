import Foundation

#if canImport(Glibc)
    import Glibc
#elseif canImport(Musl)
    import Musl
#elseif canImport(Darwin)
    import Darwin
#endif

/// A path of the examined revision that an extractor may not read, saying why: it leaves the repository, traverses a
/// symlink, has a parent that isn't a directory, can't be accessed, or isn't one of the revision's files.
public struct ExtractorInputError: Error, Hashable, Sendable, CustomStringConvertible {
    /// Why it may not be read.
    public let message: String
    /// The path as the extractor gave it.
    public let path: String

    public var description: String {
        message
    }
}

/// Paths in the examined revision: repository-relative paths that never leave the repository, and files read without
/// following a symlink, as the other SDKs read them.
public enum RepositoryPaths {
    /// The most bytes ``Request/readBytes(_:maxBytes:)`` reads unless told otherwise.
    public static let maxReadBytes = 32 * 1024 * 1024

    /// `relative`, a repository-relative path, `/`-separated: `.` and empty segments drop, and the repository's root
    /// is `""`.
    ///
    /// - Throws: ``ExtractorInputError`` when it is rooted, holds a NUL or has a `..` segment.
    public static func normalize(_ relative: String) throws -> String {
        try segments(relative).joined(separator: "/")
    }

    /// `relative`, a path in the project `project` (repository-relative, `""` for the root), as a repository-relative
    /// `/`-separated path, joined lexically: each `..` climbs one directory, out of the project if it must, never out
    /// of the repository.
    ///
    /// - Throws: ``ExtractorInputError`` when it leaves the repository.
    public static func join(_ project: String, _ relative: String) throws -> String {
        if leavesAtOnce(project) || leavesAtOnce(relative) {
            throw outside(relative)
        }
        var parts: [String] = []
        for part in split(project) + split(relative) where !part.isEmpty && part != "." {
            if part == ".." {
                guard parts.popLast() != nil else { throw outside(relative) }
            } else {
                parts.append(part)
            }
        }
        return parts.joined(separator: "/")
    }

    static func segments(_ relative: String) throws -> [String] {
        let segments = split(relative).filter { !$0.isEmpty && $0 != "." }
        if leavesAtOnce(relative) || segments.contains(where: { $0.isExactly("..") }) {
            throw outside(relative)
        }
        if ToolPath.windows, WindowsNames.refused(segments.joined(separator: "/")) {
            throw ExtractorInputError(
                message: "Extractor input \(relative) can't name a file on Windows", path: relative)
        }
        return segments
    }

    /// `path`'s segments, split on every separator scalar: one followed by a combining mark still separates two names
    /// on disk, so a parent can't hide in a segment and escape the no-follow checks.
    private static func split(_ path: String) -> [String] {
        path.exactSplit(where: { $0 == "/" || (ToolPath.windows && $0 == "\\") })
    }

    /// Whether `path` holds a NUL or starts at a root, or on Windows holds a `:` anywhere: a drive, or a stream. By
    /// scalar, as ``split(_:)`` splits: a combining mark after a `/` or a NUL makes one character of them to Swift.
    private static func leavesAtOnce(_ path: String) -> Bool {
        let scalars = path.unicodeScalars
        let first = scalars.first
        return scalars.contains("\0") || first == "/"
            || (ToolPath.windows && (first == "\\" || scalars.contains(":")))
    }

    private static func outside(_ relative: String) -> ExtractorInputError {
        ExtractorInputError(message: "Path must stay within the repository: \(relative)", path: relative)
    }

    /// The file or directory `relative` (repository-relative) names under `root`, checked segment by segment: every
    /// parent is a directory, none is a symlink, and the path itself exists and isn't one, unless `allowMissing`.
    static func resolve(_ root: String, _ relative: String, allowMissing: Bool, given: String) throws -> String {
        var cursor = root
        let parts = try segments(relative)
        var directory: ObjCBool = false
        // The root itself, when the path names it, must be a directory as much as any path below it.
        if parts.isEmpty, !allowMissing,
            !FileManager.default.fileExists(atPath: root, isDirectory: &directory) || !directory.boolValue
        {
            throw ExtractorInputError(message: "Cannot access extractor input \(relative)", path: given)
        }
        for (index, segment) in parts.enumerated() {
            cursor = (cursor as NSString).appendingPathComponent(segment)
            let type: FileAttributeType?
            do {
                type = try FileManager.default.attributesOfItem(atPath: cursor)[.type] as? FileAttributeType
            } catch {
                // Only a component that isn't there is allowed missing, never one that can't be read: what's below an
                // unreadable directory was never checked for links.
                if allowMissing, isMissing(error), !isLink(cursor) {
                    continue
                }
                throw ExtractorInputError(message: "Cannot access extractor input \(relative)", path: given)
            }
            if type == .typeSymbolicLink {
                throw ExtractorInputError(
                    message: "Extractor input may not traverse symlinks: \(relative)", path: given)
            }
            if index + 1 < parts.count, type != .typeDirectory {
                throw ExtractorInputError(
                    message: "Extractor input parent must be a directory: \(relative)", path: given)
            }
        }
        return cursor
    }

    /// The bytes of the regular file `relative` (repository-relative) under `root`, at most `maxBytes`, never through a
    /// symlink at any component below `root`, even one swapped in after the path was checked: each directory is opened
    /// relative to the one before it with `O_NOFOLLOW`. Windows has no such call in Foundation, so there a read from a
    /// revision on disk is refused rather than risked; one from Git objects reads everywhere.
    static func readBeneath(_ root: String, _ relative: String, maxBytes: Int) throws -> Data {
        let parts = try segments(relative)
        let path = (root as NSString).appendingPathComponent(parts.joined(separator: "/"))
        guard !parts.isEmpty else { throw ExtractorInputError(message: "Not a regular file: \(path)", path: relative) }
        #if os(Windows)
            throw ExtractorInputError(
                message:
                    "Cannot open \(path): the Swift SDK can't read a revision on disk on Windows without following "
                    + "links; give the extractor the revision as Git objects (access: files)",
                path: relative)
        #else
            let descriptor = try openBeneath(root, parts, path, relative)
            defer { close(descriptor) }
            var status = stat()
            guard fstat(descriptor, &status) == 0, status.st_mode & S_IFMT == S_IFREG else {
                throw ExtractorInputError(message: "Not a regular file: \(path)", path: relative)
            }
            guard Int(status.st_size) <= maxBytes else {
                throw ExtractorInputError(message: "\(path) exceeds \(maxBytes) bytes", path: relative)
            }
            // Read to the end, a chunk past the bound at most: the file may grow while it is read.
            var data = Data()
            var chunk = [UInt8](repeating: 0, count: Limits.readChunkBytes)
            while true {
                let count = chunk.withUnsafeMutableBytes { read(descriptor, $0.baseAddress, $0.count) }
                if count < 0 {
                    throw ExtractorInputError(message: "Cannot read \(path)", path: relative)
                } else if count == 0 {
                    return data
                }
                data.append(contentsOf: chunk[..<count])
                if data.count > maxBytes {
                    throw ExtractorInputError(
                        message: "\(path) exceeded \(maxBytes) bytes while reading", path: relative)
                }
            }
        #endif
    }

    #if !os(Windows)
        /// A descriptor to read the file `parts` names under `root`: each directory opened relative to the one before it
        /// with `O_NOFOLLOW`, then the file, so none swapped for a symlink after it was checked is followed.
        private static func openBeneath(_ root: String, _ parts: [String], _ path: String, _ relative: String) throws
            -> Int32
        {
            let failed = ExtractorInputError(message: "Cannot open \(path)", path: relative)
            var directory = open(root, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
            guard directory >= 0 else { throw failed }
            for segment in parts.dropLast() {
                let below = openat(directory, segment, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
                close(directory)
                guard below >= 0 else { throw failed }
                directory = below
            }
            let file = openat(directory, parts[parts.count - 1], O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
            close(directory)
            guard file >= 0 else { throw failed }
            return file
        }
    #endif
}
