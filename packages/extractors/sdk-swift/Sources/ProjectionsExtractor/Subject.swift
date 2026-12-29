/// What the extractor found of its subject: the anchors ``Request/subjectExists(_:)`` and
/// ``Request/subjectMatches(_:)`` checked, and what ``Request/finish(_:)-(Extraction)`` reports of them, its
/// `missingInputs` and `presence`.
struct Subject {
    private var missing: [String] = []
    private var checked = false
    private var found = false

    /// Whether a repository-relative `path` is within `scope`, when it declares one. An entry of `""` is the
    /// repository's root, which holds every path.
    static func inScope(_ scope: [String]?, _ path: String) -> Bool {
        guard let scope else { return true }
        return scope.contains { $0.isEmpty || path.isExactly($0) || path.startsExactly(with: $0 + "/") }
    }

    /// Fails unless `path`, an anchor's repository-relative path, is within the declared scope. An anchor outside a
    /// declared scope is an error, not absence: the revision's files there aren't listed. It is in the scope when
    /// `scope` or `declared` holds it, the latter matched as the runner matches its globs, so an anchor a glob declares
    /// is absent at a revision that lacks it.
    static func requireInScope(_ path: String, scope: [String]?, declared: [String]?) throws {
        if inScope(scope, path) || declared.map({ ScopeGlob.withinDeclared($0, path) }) ?? false {
            return
        }
        let named = declared ?? scope ?? []
        throw ProtocolError(
            Words.say(
                Messages.anchorOutsideScope, ["anchor": Words.quoted(path), "scope": named.joined(separator: ", ")])
        )
    }

    mutating func record(_ name: String, exists: Bool) {
        checked = true
        found = found || exists
        if !exists, !missing.contains(where: { $0.isExactly(name) }) {
            missing.append(name)
        }
    }

    /// An anchor as the extraction names it: without a leading `./` or a trailing `/`; `""` for the project itself,
    /// which only a path anchor may name.
    static func anchorName(_ anchor: String, glob: Bool) throws -> String {
        let invalid = ProtocolError(Words.say(Messages.anchorInvalid, ["anchor": Words.quoted(anchor)]))
        if anchor.allSatisfy(\.isWhitespace) {
            throw invalid
        }
        if anchor.startsExactly(with: "/")
            || anchor.exactSplit(where: { $0 == "/" }).contains(where: { $0.isExactly("..") })
        {
            throw ProtocolError(Words.say(Messages.anchorOutsideProject, ["anchor": Words.quoted(anchor)]))
        }
        // Trimmed by bytes: Swift reads a `/` and a combining mark after it as one character.
        var name = anchor
        while name.startsExactly(with: "./") {
            name = name.dropping(prefix: "./")
        }
        while name.utf8.last == UInt8(ascii: "/") {
            name = String(decoding: name.utf8.dropLast(), as: UTF8.self)
        }
        if !name.isExactly("."), !name.isEmpty {
            return name
        } else if glob {
            throw invalid
        } else {
            return ""
        }
    }

    /// `extraction`, normalized, with the anchors it lacks added to its `missingInputs` when none of those checked
    /// exists or it reports itself `absent`: once one exists, those checked beside it (a fallback location, say)
    /// aren't missing. And, when the extractor checked any and the extraction doesn't report its `presence`, its
    /// presence.
    func report(_ extraction: JSONObject) throws -> JSONObject {
        var reported = extraction
        let reportedAbsent = extraction.string("presence") == Presence.absent.rawValue
        if !missing.isEmpty, !found || reportedAbsent {
            let given = extraction["missingInputs"]
            // A missingInputs that isn't an array of strings is left as given, for Projections to report.
            let names = given.map { $0.arrayValue?.compactMap(\.stringValue) ?? [] } ?? []
            let strings = given.map { $0.arrayValue?.count == names.count } ?? true
            if strings {
                var all = missing
                for name in names where !all.contains(where: { $0.isExactly(name) }) {
                    all.append(name)
                }
                reported["missingInputs"] = .array(all.sorted(by: Order.bytes).map(JSONValue.string))
            }
        }
        if checked, !extraction.contains("presence") {
            let items =
                !(extraction.array("entities") ?? []).isEmpty || !(extraction.array("relationships") ?? []).isEmpty
            if !found, items {
                throw ProtocolError(
                    Words.say(
                        Messages.subjectAbsentWithItems,
                        ["missing": missing.sorted(by: Order.bytes).joined(separator: ", ")]
                    )
                )
            }
            reported["presence"] = .string(found ? Presence.present.rawValue : Presence.absent.rawValue)
        }
        return reported
    }
}
