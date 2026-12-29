import Foundation

// Paths in the project and reading the revision's files.
extension Request {
    /// `relative`, a path in the project, as a repository-relative `/`-separated path: `..` may leave the project,
    /// never the repository.
    ///
    /// - Throws: ``ExtractorInputError`` when it leaves the repository.
    public func repositoryPath(_ relative: String) throws -> String {
        try RepositoryPaths.join(project, relative)
    }

    /// Where `relative`, a path in the project, is on disk: in the revision's directory, reached through directories
    /// alone, never a symlink, and existing unless `allowMissing`. Use it for a directory to run a tool in; read files
    /// with ``readBytes(_:maxBytes:)`` or ``readText(_:)``.
    ///
    /// - Throws: ``ExtractorInputError`` when the path leaves the repository, traverses a symlink, or doesn't exist,
    ///   and ``ProtocolError`` when the request has no `repository.root`.
    public func resolvePath(_ relative: String, allowMissing: Bool = false) throws -> String {
        try RepositoryPaths.resolve(
            revisionRoot(), repositoryPath(relative), allowMissing: allowMissing, given: relative)
    }

    /// The bytes of `relative`, a file of the revision (a path in the project), at most `maxBytes`. It is never read
    /// through a symlink, and only when it is one of the revision's own files: within the declared scope, and among
    /// its files (a file Git ignores in a checkout isn't one). A commit the runner gives as Git objects, with nothing
    /// on disk, is read from them with `git`: a symbolic link is listed but never read.
    ///
    /// - Throws: ``ExtractorInputError`` when the path is refused or the file can't be read or holds more than
    ///   `maxBytes`.
    public func readBytes(_ relative: String, maxBytes: Int = RepositoryPaths.maxReadBytes) throws -> Data {
        let normalized = try repositoryPath(relative)
        try requireInScope(normalized, relative)
        if json.object("repository")?["git"] != nil {
            // Git objects, with nothing on disk: a symlink is refused when it is read.
            try requireRevisionFile(normalized, relative)
            return try given(relative) { try blobs().read(normalized, maxBytes: maxBytes) }
        }
        let root = try revisionRoot()
        // A symlink is refused before the listing is read, so the refusal says why.
        _ = try RepositoryPaths.resolve(root, normalized, allowMissing: false, given: relative)
        try requireRevisionFile(normalized, relative)
        return try given(relative) { try RepositoryPaths.readBeneath(root, normalized, maxBytes: maxBytes) }
    }

    /// What `read` reads, its ``ExtractorInputError`` naming the path as the extractor gave it, `relative`, rather
    /// than the repository-relative one it read.
    private func given(_ relative: String, _ read: () throws -> Data) throws -> Data {
        do {
            return try read()
        } catch let refused as ExtractorInputError {
            throw ExtractorInputError(message: refused.message, path: relative)
        }
    }

    /// `relative`, a UTF-8 file of the revision (a path in the project), read as ``readBytes(_:maxBytes:)`` reads it.
    /// A leading byte order mark is kept.
    ///
    /// - Throws: ``ExtractorInputError`` when the path is refused, or the file can't be read or isn't UTF-8.
    public func readText(_ relative: String) throws -> String {
        guard let text = String(validating: try readBytes(relative), as: UTF8.self) else {
            throw ExtractorInputError(message: "Cannot read UTF-8 extractor input \(relative)", path: relative)
        }
        return text
    }

    /// The revision's root directory, which must be absolute.
    private func revisionRoot() throws -> String {
        let root = try repositoryRoot
        guard (root as NSString).isAbsolutePath else {
            throw ProtocolError("The extractor request's repository.root must be absolute, not \(root)")
        }
        return root
    }

    private func requireInScope(_ normalized: String, _ relative: String) throws {
        guard let scope = json.object("repository")?.array("scope")?.compactMap(\.stringValue) else { return }
        let paths = try scope.map(RepositoryPaths.normalize)
        guard Subject.inScope(paths, normalized) else {
            throw ExtractorInputError(
                message:
                    "The extractor read \(normalized), outside its declared scope (\(paths.joined(separator: ", "))); "
                    + "declare it in the definition's scope",
                path: relative)
        }
    }

    private func requireRevisionFile(_ normalized: String, _ relative: String) throws {
        guard try revisionFiles().contains(ExactString(normalized)) else {
            throw ExtractorInputError(
                message: "\(normalized) is not a file of the examined revision (it doesn't exist, or Git ignores it)",
                path: relative)
        }
    }
}
