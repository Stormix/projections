import ProjectionsExtractor

// The extraction's own fields and its items' evidence, as ``WellFormed`` checks them.
extension WellFormed {
    /// The extraction's missing inputs and the shape of its presence.
    static func inputsAndPresence(_ document: JSONObject) throws {
        if let missing = document["missingInputs"] {
            try missingInputs(missing)
        }
        if let presence = document["presence"], presence != "present", presence != "absent" {
            throw malformed("/presence must be present or absent")
        }
    }

    /// The most missing inputs an extraction names, as the schema bounds them.
    static let maxMissingInputs = 256

    /// The longest missing input, in Unicode scalars, as the schema bounds one.
    static let maxMissingInputChars = 1024

    /// Checks missing inputs in the Engine's order: their count, then each in turn, then that they are distinct.
    private static func missingInputs(_ value: JSONValue) throws {
        guard let paths = value.arrayValue, paths.count <= maxMissingInputs else {
            throw malformed("/missingInputs must be an array of at most \(maxMissingInputs) paths")
        }
        for (index, path) in paths.enumerated() {
            guard text(path) else { throw malformed("/missingInputs/\(index) must be a nonblank path") }
            let scalars = path.stringValue?.unicodeScalars
            if (scalars?.count ?? 0) > maxMissingInputChars || scalars?.contains("\u{0}") == true {
                throw malformed(
                    "/missingInputs/\(index) must be a path of at most \(maxMissingInputChars) characters without NULs")
            }
        }
        guard uniqueTexts(value) else { throw malformed("/missingInputs must be distinct") }
    }

    /// Whether the extraction's presence agrees with its items and missing inputs.
    static func presence(_ document: JSONObject) throws {
        let items = (document.array("entities") ?? []).count + (document.array("relationships") ?? []).count
        if document["presence"] == "absent", items > 0 || (document.array("missingInputs") ?? []).isEmpty {
            throw malformed("an absent extraction has no items, and names what is missing in /missingInputs")
        }
    }

    static func evidence(_ value: JSONValue, _ at: String) throws {
        guard let evidence = value.arrayValue else { throw malformed("\(at) must be an array") }
        for (index, each) in evidence.enumerated() {
            let whereAt = "\(at)/\(index)"
            guard let fields = each.objectValue, Set(fields.keys).isSubset(of: ["kind", "source", "location"]),
                text(fields["kind"]), text(fields["source"])
            else {
                throw malformed(
                    "\(whereAt) must be an object with a kind and a source, and nothing else but a location")
            }
            guard let location = fields["location"] else { continue }
            guard let place = location.objectValue, Set(place.keys).isSubset(of: ["line", "column"]),
                position(place["line"]), place["column"] == nil || position(place["column"])
            else {
                throw malformed("\(whereAt)/location must be an object with a line, and a column, from 1")
            }
        }
    }
}
