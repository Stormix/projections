/// An extraction as the protocol writes it, checked as the other SDKs check it: its schema a domain schema, its items
/// (listed, or keyed by ID) objects with the fields each needs, listed in order of ID (UTF-16 code units, the Engine's
/// order), no ID shared, and no field an extraction hasn't. The runner checks the rest.
enum Normalization {
    /// An extraction's optional fields, besides its entities and relationships, as its message lists them.
    static let optional = ["metadata", "missingInputs", "presence", "presentation", "vocabularies", "volatile"]

    /// The fields each kind of item needs, and what one is called.
    private struct Items {
        let field: String
        let singular: String
        let required: [String]
    }

    private static let entities = Items(field: "entities", singular: "entity", required: ["kind", "label"])
    private static let relationships = Items(
        field: "relationships", singular: "relationship", required: ["kind", "from", "to"])

    /// `document` normalized: its fields in the protocol's order, its items listed in order of ID, without the null
    /// optional fields.
    static func normalized(_ document: JSONObject) throws -> JSONObject {
        for field in document.keys {
            let known =
                ["protocolVersion", "schema", "entities", "relationships"].contains(field) || optional.contains(field)
            if !known {
                throw ProtocolError(
                    Words.say(
                        Messages.extractionUnknownField,
                        ["field": Words.quoted(field), "fields": optional.joined(separator: ", ")]
                    )
                )
            }
        }
        var schema = document["schema"] ?? .null
        if schema.isNull {
            schema = .string(Contract.defaultSchema)
        }
        guard case .string(let schemaName) = schema, schemaName.contains("/") else {
            throw ProtocolError(
                Words.say(
                    Messages.schemaNotDomain,
                    ["defaultSchema": Words.quoted(Contract.defaultSchema), "schema": Words.quoted(schema)]
                )
            )
        }
        let listedEntities = try items(document, entities)
        let listedRelationships = try items(document, relationships)
        var seen: [ExactString: JSONObject] = [:]
        for item in listedEntities + listedRelationships {
            let id = item.string("id") ?? ""
            if let first = seen[ExactString(id)] {
                throw ProtocolError(
                    Words.say(
                        Messages.duplicateId,
                        ["id": Words.quoted(id), "first": named(first), "second": Self.named(item)])
                )
            }
            seen[ExactString(id)] = item
        }
        var normalized: JSONObject = [
            "protocolVersion": .number(JSONNumber(Contract.protocolVersion)),
            "schema": schema,
            "entities": .array(listedEntities.map(JSONValue.object)),
            "relationships": .array(listedRelationships.map(JSONValue.object)),
        ]
        for (field, value) in document where optional.contains(field) && !value.isNull {
            normalized[field] = value
        }
        return normalized
    }

    /// The items of `kind`, listed and checked, in order of ID.
    private static func items(_ document: JSONObject, _ kind: Items) throws -> [JSONObject] {
        let given = document[kind.field] ?? .array([])
        var listed: [JSONObject] = []
        switch given {
        case .object(let keyed):
            for (key, value) in keyed {
                guard case .object(let item) = value else {
                    throw ProtocolError(
                        Words.say(
                            Messages.itemNotObject,
                            ["field": kind.field, "key": Words.quoted(key), "kind": value.described]
                        )
                    )
                }
                if let id = item["id"], id.stringValue.map({ !$0.isExactly(key) }) ?? true {
                    throw ProtocolError(
                        Words.say(
                            Messages.itemKeyMismatch,
                            ["field": kind.field, "key": Words.quoted(key), "id": Words.quoted(id)]
                        )
                    )
                }
                var withID: JSONObject = ["id": .string(key)]
                for (name, member) in item where name != "id" {
                    withID[name] = member
                }
                listed.append(withID)
            }
        case .array(let array):
            for (index, value) in array.enumerated() {
                guard case .object(let item) = value else {
                    throw ProtocolError(
                        Words.say(
                            Messages.itemNotObject,
                            ["field": kind.field, "key": String(index), "kind": value.described])
                    )
                }
                guard item.contains("id") else {
                    throw ProtocolError(Words.say(Messages.itemNoId, ["field": kind.field, "index": String(index)]))
                }
                listed.append(item)
            }
        default:
            throw ProtocolError(Words.say(Messages.itemsNotCollection, ["field": kind.field, "kind": given.described]))
        }
        for item in listed {
            let id = item["id"]
            guard case .string(let identifier)? = id, !identifier.isEmpty else {
                let article = Words.article(kind.singular)
                throw ProtocolError(
                    Words.say(
                        Messages.itemIdNotString,
                        ["item": article.prefix(1).uppercased() + article.dropFirst(), "id": Words.quoted(id)]
                    )
                )
            }
            for field in kind.required where item.string(field) == nil {
                throw ProtocolError(
                    Words.say(Messages.itemNeedsField, ["item": kind.singular, "id": Words.quoted(id), "field": field])
                )
            }
        }
        return listed.sorted { Order.utf16($0.string("id") ?? "", $1.string("id") ?? "") }
    }

    /// An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
    /// endpoints), and where its first evidence is.
    private static func named(_ item: JSONObject) -> String {
        let label = item["label"] ?? .null
        let name =
            label.isNull && item.contains("from")
            ? "\(Words.quoted(item["from"])) \u{2192} \(Words.quoted(item["to"]))"
            : Words.quoted(label)
        // Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
        guard let evidence = item.array("evidence"), let first = evidence.first?.objectValue,
            let source = first.string("source")
        else {
            return name
        }
        let line = first.object("location")?["line"]?.numberValue?.intValue.map { ":\($0)" } ?? ""
        return "\(name) (\(source)\(line))"
    }
}
