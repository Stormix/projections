import ProjectionsExtractor

/// The extension conformance harness: checks that a team's extractor, extending a built-in, keeps every item the
/// built-in draws, draws a well-formed extraction, and draws the same one again.
public enum Preservation {
    private static let collections = ["entities", "relationships"]

    /// Runs `builtIn` once and `extend` twice, and returns what the extension adds.
    ///
    /// - Parameters:
    ///   - builtIn: The built-in's extraction.
    ///   - extend: The extension's extraction, of the same input.
    ///   - equivalent: Whether a built-in item the extension changed (before, then after, as JSON) still counts as
    ///     kept: a built-in's documented exception. None does by default.
    /// - Throws: ``PreservationError`` unless the extension keeps the built-in's schema and every one of its items,
    ///   draws a well-formed extraction, and draws the same one again; and whatever the extractors throw.
    public static func compose(
        builtIn: () throws -> Extraction,
        extend: () throws -> Extraction,
        equivalent: ((JSONObject, JSONObject) -> Bool)? = nil
    ) throws -> Composition {
        // Each result is kept as JSON before the next run, so items they share can't change what was drawn.
        let before = try snapshot(builtIn())
        let extended = try snapshot(extend())
        guard before["schema"] == extended["schema"] else {
            throw PreservationError(Messages.extensionChangedSchema)
        }
        let again = try snapshot(extend())
        let built = try wellFormed(before)
        let drawn = try wellFormed(extended)
        guard try wellFormed(again) == drawn else {
            throw PreservationError(Messages.extensionNotDeterministic)
        }
        var existing = Set<String>()
        for collection in collections {
            var after: [String: JSONObject] = [:]
            for item in items(drawn, collection) {
                after[id(item)] = item
            }
            for item in items(built, collection) {
                let id = id(item)
                existing.insert(id)
                guard let found = after[id] else {
                    throw PreservationError(Messages.extensionLostItem.replacingFirst("{id}", with: id))
                }
                guard item == found || equivalent?(item, found) == true else {
                    throw PreservationError(Messages.extensionChangedItem.replacingFirst("{id}", with: id))
                }
            }
        }
        let added = collections.flatMap { items(drawn, $0).map(id) }.filter { !existing.contains($0) }
        return Composition(
            builtIn: try JSONValue.object(built).decode(),
            extended: try JSONValue.object(drawn).decode(),
            added: added.sorted { $0.utf16.lexicographicallyPrecedes($1.utf16) }
        )
    }

    private static func snapshot(_ extraction: Extraction) throws -> JSONObject {
        do {
            return try JSONValue(encoding: Extractor.normalize(extraction)).objectValue ?? JSONObject()
        } catch let malformed as ProtocolError {
            throw PreservationError(malformed.message)
        }
    }

    private static func wellFormed(_ snapshot: JSONObject) throws -> JSONObject {
        try WellFormed.check(snapshot)
        let entities = Set(items(snapshot, "entities").map(id))
        for relationship in items(snapshot, "relationships") {
            guard let from = relationship.string("from"), let to = relationship.string("to"), entities.contains(from),
                entities.contains(to)
            else {
                throw PreservationError(
                    "The relationship \(JSONValue.string(id(relationship)).json) has an endpoint the extraction doesn't draw"
                )
            }
        }
        let current = entities.union(items(snapshot, "relationships").map(id))
        var claims: [String: String] = [:]
        for collection in collections {
            for item in items(snapshot, collection) {
                var own = Set<String>()
                for previous in try previousIDs(item) {
                    let claimed = claims[previous]
                    if current.contains(previous) || !own.insert(previous).inserted
                        || (claimed != nil && claimed != collection)
                    {
                        throw PreservationError(
                            Messages.extensionAmbiguousPreviousId.replacingFirst(
                                "{id}", with: JSONValue.string(previous).json))
                    }
                    claims[previous] = collection
                }
            }
        }
        return snapshot
    }

    private static func previousIDs(_ item: JSONObject) throws -> [String] {
        guard let given = item["previousIds"] else { return [] }
        let ids = given.arrayValue?.compactMap(\.stringValue) ?? []
        guard ids.count == given.arrayValue?.count, ids.allSatisfy({ !$0.allSatisfy(\.isWhitespace) }) else {
            throw PreservationError(
                "The item \(JSONValue.string(id(item)).json) has previousIds that aren't a list of nonblank IDs")
        }
        return ids
    }

    private static func items(_ extraction: JSONObject, _ collection: String) -> [JSONObject] {
        (extraction.array(collection) ?? []).compactMap(\.objectValue)
    }

    private static func id(_ item: JSONObject) -> String {
        item.string("id") ?? ""
    }
}

/// What ``Preservation/compose(builtIn:extend:equivalent:)`` found: both extractions, normalized, and the IDs the
/// extension adds, in UTF-16 code unit order.
public struct Composition: Sendable {
    /// The built-in's extraction.
    public let builtIn: Extraction
    /// The extension's extraction.
    public let extended: Extraction
    /// The IDs of the items the extension adds.
    public let added: [String]
}

/// An extension that doesn't preserve the built-in's items, in the shared words.
public struct PreservationError: Error, Hashable, Sendable, CustomStringConvertible {
    /// What the extension did, in the shared words.
    public let message: String

    init(_ message: String) {
        self.message = message
    }

    public var description: String {
        message
    }
}

extension String {
    fileprivate func replacingFirst(_ placeholder: String, with value: String) -> String {
        guard let range = range(of: placeholder) else { return self }
        return replacingCharacters(in: range, with: value)
    }
}
