import Foundation

#if canImport(Glibc)
    import Glibc
#elseif canImport(Musl)
    import Musl
#elseif canImport(Darwin)
    import Darwin
#elseif os(Windows)
    import ucrt
#endif

/// The extractor request the runner sent, and what the extractor reports beside its extraction: the projection's
/// definition and inputs, the examined revision's directory and files, the subject's anchors, warnings, and tools run
/// in the runner's supervision. ``Extractor/run(summaries:_:)`` reads it on stdin and gives it to the extractor.
public final class Request: @unchecked Sendable {
    /// The request as it was read, every field the runner sent.
    public let json: JSONObject
    private let lock = NSLock()
    private var reported: [Diagnostic] = []
    private var subject = Subject()
    private var listing: [String]?
    private var gitTree: GitTree?
    private var gitBlobs: GitBlobs?
    private var ownFiles: Set<ExactString>?
    /// Where warnings are written: the entry point's stderr, or this process's when the request is used alone.
    var log: (String) -> Void = Request.standardErrorLog

    /// Writes `line` to this process's stderr.
    static let standardErrorLog: @Sendable (String) -> Void = { line in
        FileHandle.standardError.write(Data((line + "\n").utf8))
    }

    private init(_ json: JSONObject) {
        self.json = json
    }

    /// The extractor request on stdin, checked: one this SDK speaks.
    ///
    /// - Throws: ``ProtocolError`` when there is no request on stdin (it is a terminal), or it is too large, isn't JSON
    ///   or a JSON object, or speaks another protocol version.
    public static func readStandardInput() throws -> Request {
        if Request.interactive {
            throw ProtocolError(Messages.noRequest)
        }
        var data = Data()
        while let chunk = try FileHandle.standardInput.read(upToCount: Limits.readChunkBytes), !chunk.isEmpty {
            if data.count + chunk.count > Contract.maxRequestBytes {
                throw ProtocolError(
                    "The extractor request on stdin is over \(Contract.maxRequestBytes) bytes, the most it holds")
            }
            data.append(chunk)
        }
        return try Request(data: data)
    }

    /// Whether stdin is a terminal, which sends no request.
    private static var interactive: Bool {
        #if os(Windows)
            _isatty(0) != 0
        #else
            isatty(0) != 0
        #endif
    }

    /// The extractor request `data` holds, checked as ``readStandardInput()`` checks it.
    ///
    /// - Throws: ``ProtocolError`` when it isn't JSON or a JSON object, or speaks another protocol version.
    public convenience init(data: Data) throws {
        let value: JSONValue
        do {
            value = try JSONValue.parse(data)
        } catch {
            throw ProtocolError(
                Words.say(Messages.requestNotJson, ["error": (error as? JSONParseError)?.message ?? "\(error)"]))
        }
        guard case .object(var request) = value else {
            throw ProtocolError(Messages.requestNotObject)
        }
        let protocolVersion = String(Contract.protocolVersion)
        guard let version = request["protocolVersion"] else {
            throw ProtocolError(Words.say(Messages.requestNoProtocolVersion, ["protocolVersion": protocolVersion]))
        }
        // 0.0 and 0e10 are this protocol's too.
        guard case .number(let number) = version, number.doubleValue == Double(Contract.protocolVersion) else {
            throw ProtocolError(
                Words.say(
                    Messages.requestProtocolVersion,
                    ["version": Words.quoted(version), "protocolVersion": protocolVersion]
                )
            )
        }
        request["protocolVersion"] = .number(JSONNumber(Contract.protocolVersion))
        self.init(request)
    }

    /// The extractor request `json` writes, checked as ``readStandardInput()`` checks it.
    public convenience init(json: String) throws {
        try self.init(data: Data(json.utf8))
    }

    /// The request as the protocol's types read it: every field the runner sent, typed, those this SDK doesn't model
    /// kept in each type's `unknownFields`.
    ///
    /// - Throws: `DecodingError` when the request lacks a field the protocol requires, or has one of another type.
    public var message: ExtractorRequest {
        get throws { try JSONValue.object(json).decode() }
    }

    // MARK: The accessors

    private var repository: JSONObject {
        json.object("repository") ?? JSONObject()
    }

    /// The definition's project, relative to the repository's root and `/`-separated; `""` for the root.
    public var project: String {
        repository.string("project") ?? ""
    }

    /// The examined revision's root directory (`repository.root`).
    ///
    /// - Throws: ``ProtocolError`` when the request has none, as when the runner gives the revision as Git objects.
    public var repositoryRoot: String {
        get throws {
            guard let root = repository.string("root"), !root.isEmpty else {
                throw ProtocolError(Messages.noRoot)
            }
            return root
        }
    }

    /// The project's directory in the examined revision: read its files here, and give evidence relative to it.
    ///
    /// - Throws: ``ProtocolError`` when the request has no `repository.root`.
    public var root: String {
        get throws { Request.within(try repositoryRoot, project) }
    }

    /// The project's directory where its dependencies (a package's `.build`, `node_modules`) are installed, or nil.
    public var checkout: String? {
        guard let checkout = repository.string("checkout"), !checkout.isEmpty else { return nil }
        return Request.within(checkout, project)
    }

    /// The custom extractor's own cache directory for its projection, kept across runs and revisions for what it builds
    /// and downloads, never its extractions; nil for a built-in and under container isolation.
    public var cacheDirectory: String? {
        guard let directory = json.object("cache")?.string("directory"), !directory.isEmpty else { return nil }
        return directory
    }

    /// The projection's ID.
    public var id: String? {
        json.object("projection")?.string("id")
    }

    /// The projection's definition, as JSON.
    public var definition: JSONObject {
        json.object("projection")?.object("definition") ?? JSONObject()
    }

    /// The definition's `inputs`, or an empty object when it has none.
    public var inputs: JSONObject {
        definition.object("inputs") ?? JSONObject()
    }

    /// Whether the run is trusted (`--trust`).
    public var trusted: Bool {
        json.object("capabilities")?["trusted"] == .bool(true)
    }

    /// `project`'s directory under `directory`, with the platform's separator unless it ends with one.
    private static func within(_ directory: String, _ project: String) -> String {
        guard !project.isEmpty else { return directory }
        let separator = ToolPath.windows ? "\\" : "/"
        let joined = ToolPath.windows ? project.replacingOccurrences(of: "/", with: "\\") : project
        let separated = directory.hasSuffix("/") || (ToolPath.windows && directory.hasSuffix("\\"))
        return separated ? directory + joined : directory + separator + joined
    }

    // MARK: The revision's files

    /// The project's files in the examined revision: project-relative, `/`-separated and in byte order, only those in
    /// `repository.scope` when it declares one. They are the revision's own files, what Git lists for it (a commit's
    /// tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
    /// definition declares (`repository.buildOutputs`), even where Git ignores it. The runner lists them before any
    /// prepare step runs, so installed dependencies and generated files are never among them, though they stay on disk
    /// to read by path. List the revision's files with this rather than walking ``root`` or running `git ls-files`
    /// yourself, which fails in a copy.
    ///
    /// - Throws: ``ProtocolError`` when the runner's listing isn't one, or Git can't list them.
    public func files() throws -> [String] {
        // Listed from the repository's root, so a revision from before a nested project existed has no files in it.
        let names = try own() + (repository["buildOutputs"]?.arrayValue?.compactMap(\.stringValue) ?? [])
        let prefix = project.isEmpty ? "" : project + "/"
        let scope = repository["scope"]?.arrayValue?.compactMap(\.stringValue)
        var seen = Set<ExactString>()
        var files: [String] = []
        for path in names where path.startsExactly(with: prefix) && Subject.inScope(scope, path) {
            let file = path.dropping(prefix: prefix)
            if seen.insert(ExactString(file)).inserted {
                files.append(file)
            }
        }
        return files.sorted(by: Order.bytes)
    }

    private func listed() throws -> [String] {
        if let listing = lock.withLock({ listing }) {
            return listing
        }
        let files = try files()
        lock.withLock { listing = files }
        return files
    }

    /// The revision's own files: the runner's listing, else the commit's tree, a copy walked or what Git lists.
    private func own() throws -> [String] {
        if let file = repository.object("files")?.string("file") {
            return try RevisionFiles.listed(file)
        } else if repository["git"] != nil {
            return try tree().files
        } else if repository.string("mode") == "materialized" {
            return try RevisionFiles.walked(try repositoryRoot)
        } else {
            return try RevisionFiles.gitListed(try repositoryRoot)
        }
    }

    /// The examined commit's tree, in `git-objects` mode (`repository.git`), listed once, whichever thread asks first.
    func tree() throws -> GitTree {
        try lock.withLock {
            if let gitTree {
                return gitTree
            }
            let opened = try GitTree(repository.object("git"))
            gitTree = opened
            return opened
        }
    }

    /// The examined commit's blobs, read with one `git cat-file --batch`, started once.
    func blobs() throws -> GitBlobs {
        let tree = try tree()
        return lock.withLock {
            if let gitBlobs {
                return gitBlobs
            }
            let opened = GitBlobs(tree)
            gitBlobs = opened
            return opened
        }
    }

    /// The revision's own files, repository-relative, with the build outputs the definition declares.
    func revisionFiles() throws -> Set<ExactString> {
        if let ownFiles = lock.withLock({ ownFiles }) {
            return ownFiles
        }
        let outputs = try (json.object("repository")?.array("buildOutputs") ?? []).compactMap(\.stringValue)
            .map(RepositoryPaths.normalize)
        let files = Set(try (own() + outputs).map { ExactString(try RepositoryPaths.normalize($0)) })
        lock.withLock { ownFiles = files }
        return files
    }

    // MARK: The subject's anchors

    /// Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema file),
    /// is one of the project's ``files()`` or a folder holding some. One that isn't is a missing input when no anchor
    /// exists, and ``finish(_:)-(Extraction)`` reports the subject's `presence`: `absent` when no anchor checked exists
    /// (the extraction must then have no items), else `present`. Don't check inputs whose absence leaves the subject
    /// in place this way.
    ///
    /// - Throws: ``ProtocolError`` when the anchor is blank, outside the project, or outside the declared scope.
    public func subjectExists(_ path: String) throws -> Bool {
        let name = try Subject.anchorName(path, glob: false)
        try checkAnchorScope(name)
        let exists = try name.isEmpty || listed().contains { $0.isExactly(name) || $0.startsExactly(with: name + "/") }
        lock.withLock { subject.record(name, exists: exists) }
        return exists
    }

    /// ``subjectExists(_:)`` for a glob anchor: whether `pattern` (`*` within a folder, `**` across folders, `?` one
    /// character) matches one of the project's ``files()``. One that matches none is a missing input when no anchor
    /// exists. A literal outside the declared scope is an error, as for ``subjectExists(_:)``; a pattern with a
    /// wildcard is matched within the listed scope.
    ///
    /// - Throws: ``ProtocolError`` when the anchor is blank, outside the project, or a literal outside the declared
    ///   scope.
    public func subjectMatches(_ pattern: String) throws -> Bool {
        let name = try Subject.anchorName(pattern, glob: true)
        if !name.contains("*"), !name.contains("?") {
            try checkAnchorScope(name)
        }
        let glob = AnchorGlob(name)
        let matches = try listed().contains(where: glob.matches)
        lock.withLock { subject.record(name, exists: matches) }
        return matches
    }

    private func checkAnchorScope(_ name: String) throws {
        guard !name.isEmpty else { return }
        let path = project.isEmpty ? name : project + "/" + name
        try Subject.requireInScope(
            path,
            scope: repository["scope"]?.arrayValue?.compactMap(\.stringValue),
            declared: repository["declaredScope"]?.arrayValue?.compactMap(\.stringValue)
        )
    }

    // MARK: Warnings, the extraction and failures

    /// The warnings ``warn(_:)-(Diagnostic)`` reported, at most ``Contract/maxWarnings``.
    public var warnings: [Diagnostic] {
        lock.withLock { reported }
    }

    /// Reports `warning` about the examined revision without failing: the extraction is written with it among its
    /// `warnings`, which the runner records with the saved extraction's limitations; it is also written to stderr. At
    /// most ``Contract/maxWarnings`` are kept.
    ///
    /// - Throws: ``ProtocolError`` when it has no message, or a position below 1.
    public func warn(_ warning: Diagnostic) throws {
        let checked = try warning.checked("A warning")
        // Logged under the lock too, so warnings from several threads reach the log one at a time.
        lock.withLock {
            log("warning: \(checked)")
            if reported.count < Contract.maxWarnings {
                reported.append(checked)
            }
        }
    }

    /// Reports a warning of `message` alone, as ``warn(_:)-(Diagnostic)`` does.
    ///
    /// - Throws: ``ProtocolError`` when the message is blank.
    public func warn(_ message: String) throws {
        try warn(Diagnostic(message))
    }

    /// `extraction` ready to write: its `protocolVersion` and `schema`; its entities and relationships listed in order
    /// of ID (UTF-16 code units, the Engine's order), each checked for its basic shape (an ID, unique across both; an
    /// entity's kind and label; a relationship's kind, from and to); and what the extractor found of its subject: the
    /// anchors it lacks added to `missingInputs` when none exists or the extraction reports itself `absent`, and, when
    /// it checked any and the extraction doesn't report `presence` itself, `presence` (`absent` when none exists, which
    /// fails if there are items, else `present`). The runner checks the rest.
    ///
    /// - Throws: ``ProtocolError`` when it isn't a well-formed extraction, or the subject is absent and it has items.
    public func finish(_ extraction: Extraction) throws -> Extraction {
        try JSONValue.object(finish(Request.document(extraction))).decode()
    }

    /// `document`, an extraction as JSON (its items listed, or keyed by ID), ready to write, as
    /// ``finish(_:)-(Extraction)`` readies a typed one, with every shape it can take checked.
    ///
    /// - Throws: ``ProtocolError`` when it isn't a well-formed extraction, or the subject is absent and it has items.
    public func finish(_ document: JSONObject) throws -> JSONObject {
        let normalized = try Normalization.normalized(document)
        let subject = lock.withLock { self.subject }
        return try subject.report(normalized)
    }

    /// `extraction` as JSON.
    static func document(_ extraction: Extraction) throws -> JSONObject {
        guard case .object(let document) = try JSONValue(encoding: extraction) else {
            throw ProtocolError("An extraction is a JSON object")
        }
        return document
    }

    /// `extraction` as the protocol writes it, with the warnings ``warn(_:)-(Diagnostic)`` reported beside it (the
    /// runner takes them off before reading it). Call ``finish(_:)-(Extraction)`` first; the entry point does both.
    ///
    /// - Throws: `EncodingError` when it holds a number JSON can't hold.
    public func encode(_ extraction: Extraction) throws -> Data {
        encode(try Request.document(extraction))
    }

    /// `document`, an extraction as JSON, as the protocol writes it, with the warnings beside it, as
    /// ``encode(_:)-(Extraction)`` writes a typed one.
    public func encode(_ document: JSONObject) -> Data {
        var written = document
        let warnings = self.warnings
        if !warnings.isEmpty {
            written["warnings"] = .array(warnings.map { .object($0.json) })
        }
        return Data(JSONValue.object(written).json.utf8)
    }

    /// The failure report for `failure`, with the warnings reported so far:
    /// `{"protocolVersion": 0, "failure": {"summary", "first"}, "warnings"}`.
    public func failureReport(_ failure: ExtractorFailure) -> JSONObject {
        Extractor.report(failure, warnings: warnings)
    }
}
