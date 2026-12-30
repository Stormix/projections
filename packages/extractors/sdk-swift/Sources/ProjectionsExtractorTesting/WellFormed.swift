import ProjectionsExtractor

/// An extraction checked against the extraction schema's structure, as the PHP and Java harnesses check one: its
/// fields, closed, and its items'. The names of domain schemas and vocabularies, and their rules, are the Engine's to
/// check.
enum WellFormed {
    /// An extraction's fields.
    private static let documentFields: Set<String> = [
        "protocolVersion", "schema", "vocabularies", "entities", "relationships", "volatile", "presentation",
        "missingInputs", "presence", "metadata",
    ]

    /// The fields each kind of item needs, and those it may have besides, in the order the Engine reads them.
    private static let itemFields: [(collection: String, needs: [String], optional: Set<String>)] = [
        ("entities", ["id", "kind"], annotations),
        ("relationships", ["id", "kind", "from", "to"], annotations),
    ]

    private static let annotations: Set<String> = [
        "label", "labelFormat", "labelParts", "data", "previousIds", "evidence", "confidence",
    ]

    static let labelFormats: Set<String> = ["code", "text"]

    private static let confidence: Set<String> = ["authoritative", "derived", "inferred"]

    /// The largest number a position may be: JavaScript's safe integers, as the schema bounds them.
    static let maxSafe = 9_007_199_254_740_991

    /// - Throws: ``PreservationError`` when `snapshot` isn't well formed.
    static func check(_ snapshot: JSONObject) throws {
        if let unknown = snapshot.keys.filter({ !documentFields.contains($0) }).min() {
            throw malformed("an extraction has no field \(unknown)")
        }
        if let vocabularies = snapshot["vocabularies"], !uniqueTexts(vocabularies) {
            throw malformed("/vocabularies must be distinct vocabulary names")
        }
        try values(snapshot)
        try declarations(snapshot)
        try inputsAndPresence(snapshot)
        for (collection, needs, optional) in itemFields {
            for (index, value) in (snapshot.array(collection) ?? []).enumerated() {
                try item(value, collection, index, (needs, optional))
            }
        }
        try presence(snapshot)
        if let metadata = snapshot["metadata"], metadata.objectValue == nil {
            throw malformed("/metadata must be an object")
        }
    }

    private static func item(
        _ value: JSONValue, _ collection: String, _ index: Int, _ fields: (needs: [String], optional: Set<String>)
    ) throws {
        let at = "/\(collection)/\(index)"
        guard case .object(let item) = value else { throw malformed("\(at) must be an object") }
        for name in fields.needs where !text(item[name]) {
            throw malformed("\(at)/\(name) must be a nonblank string")
        }
        if let unknown = item.keys.filter({ !fields.needs.contains($0) && !fields.optional.contains($0) }).min() {
            throw malformed("\(at) has no field \(unknown)")
        }
        let label = item["label"]
        if (collection == "entities" || label != nil), label?.stringValue == nil {
            throw malformed("\(at)/label must be a string")
        } else if let format = item["labelFormat"], !labelFormats.contains(format.stringValue ?? "") {
            throw malformed("\(at)/labelFormat must be code or text")
        } else if let parts = item["labelParts"], !labelParts(parts, label?.stringValue) {
            throw malformed(
                "\(at)/labelParts must be runs of text, each with its format, that join exactly to its label")
        } else if let data = item["data"], data.objectValue == nil {
            throw malformed("\(at)/data must be an object")
        } else if let previous = item["previousIds"], !uniqueTexts(previous) {
            throw malformed("\(at)/previousIds must be distinct nonblank strings")
        } else if let given = item["confidence"], !confidence.contains(given.stringValue ?? "") {
            throw malformed("\(at)/confidence must be one of \(confidence.sorted().joined(separator: ", "))")
        }
        if let evidence = item["evidence"] {
            try self.evidence(evidence, "\(at)/evidence")
        }
    }

    /// Whether `parts` are runs of text, each with its format, whose texts join to `label`, as the Engine requires.
    private static func labelParts(_ parts: JSONValue, _ label: String?) -> Bool {
        guard let runs = parts.arrayValue, !runs.isEmpty else { return false }
        var joined = ""
        for run in runs {
            guard let part = run.objectValue, Set(part.keys) == ["format", "text"],
                let text = part.string("text"), !text.isEmpty, labelFormats.contains(part.string("format") ?? "")
            else {
                return false
            }
            joined += text
        }
        return label.map { joined.utf8.elementsEqual($0.utf8) } ?? false
    }

    static func text(_ value: JSONValue?) -> Bool {
        guard let text = value?.stringValue else { return false }
        return !text.unicodeScalars.allSatisfy(\.properties.isWhitespace)
    }

    static func uniqueTexts(_ value: JSONValue) -> Bool {
        guard let values = value.arrayValue, values.allSatisfy({ text($0) }) else { return false }
        let bytes = values.compactMap(\.stringValue).map { Array($0.utf8) }
        return Set(bytes).count == bytes.count
    }

    static func position(_ value: JSONValue?) -> Bool {
        guard let whole = value?.numberValue?.intValue else { return false }
        return whole >= 1 && whole <= maxSafe
    }

    static func malformed(_ detail: String) -> PreservationError {
        PreservationError("Extraction is not well formed: \(detail)")
    }
}
