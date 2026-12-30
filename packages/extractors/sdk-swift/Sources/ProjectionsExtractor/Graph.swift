/// The items a pipeline's stages draw, each kept once by its ID, in the protocol's order once drawn: what a built-in's
/// stages and a team's add to, each in namespaces of its own.
public struct Graph: Sendable {
    private var entities: [ExactString: Entity] = [:]
    private var relationships: [ExactString: Relationship] = [:]
    /// The namespaces the built-in reserves, which ``draw(_:)`` refuses.
    public let reserved: [String]

    /// An empty graph, whose built-in reserves `reserved`.
    public init(reserved: [String] = []) {
        self.reserved = reserved
    }

    /// Adds `entity`, whose ID is in a namespace of its own (`<namespace>:<key>`), not one the built-in reserves.
    ///
    /// - Throws: ``ProtocolError`` when its ID isn't in such a namespace, or ``add(_:)`` refuses it.
    @discardableResult
    public mutating func draw(_ entity: Entity) throws -> String {
        // By scalar: a colon before a combining mark is one character to Swift, but still the separator.
        let scalars = entity.id.unicodeScalars
        guard let colon = scalars.firstIndex(of: ":") else {
            throw ProtocolError(
                "The entity \(Words.quoted(entity.id)) needs an ID in a namespace of its own, <namespace>:<key>")
        }
        _ = try ExtensionNamespace(String(scalars[..<colon]), reserved: reserved).id(
            String(scalars[scalars.index(after: colon)...]))
        return try add(entity)
    }

    /// Adds `entity`, kept once: one already drawn with its ID stays as it was.
    ///
    /// - Throws: ``ProtocolError`` when it has no ID or kind, or a relationship has its ID. Its label may be blank, as
    ///   the extraction schema allows.
    @discardableResult
    public mutating func add(_ entity: Entity) throws -> String {
        guard !entity.id.isBlank, !entity.kind.isBlank else {
            throw ProtocolError("An entity needs an ID and a kind")
        }
        if relationships[ExactString(entity.id)] != nil {
            throw ProtocolError("An entity and a relationship share the ID \(Words.quoted(entity.id))")
        }
        if entities[ExactString(entity.id)] == nil {
            entities[ExactString(entity.id)] = entity
        }
        return entity.id
    }

    /// Adds the relationship of `kind` from `from` to `to`, its ID ``relationshipID(_:from:to:)``.
    ///
    /// - Throws: ``ProtocolError`` as ``connect(_:)`` does.
    @discardableResult
    public mutating func connect(_ kind: String, from: String, to: String) throws -> String {
        try connect(Relationship(id: Graph.relationshipID(kind, from: from, to: to), kind: kind, from: from, to: to))
    }

    /// Adds `relationship`, kept once: one drawn again with its ID, kind and endpoints stays as it was.
    ///
    /// - Throws: ``ProtocolError`` when it lacks an ID, a kind or an endpoint, an entity has its ID, or its ID
    ///   identifies another link.
    @discardableResult
    public mutating func connect(_ relationship: Relationship) throws -> String {
        let id = relationship.id
        guard !id.isBlank, !relationship.kind.isBlank, !relationship.from.isBlank, !relationship.to.isBlank else {
            throw ProtocolError("A relationship needs an ID, a kind and both endpoints")
        }
        if entities[ExactString(id)] != nil {
            throw ProtocolError("An entity and a relationship share the ID \(Words.quoted(id))")
        }
        if let existing = relationships[ExactString(id)] {
            let same =
                existing.kind.isExactly(relationship.kind) && existing.from.isExactly(relationship.from)
                && existing.to.isExactly(relationship.to)
            if !same {
                throw ProtocolError(
                    "The relationship ID \(Words.quoted(id)) identifies two links of other kinds or endpoints")
            }
        } else {
            relationships[ExactString(id)] = relationship
        }
        return id
    }

    /// A relationship's ID, as the stage contract writes it: `kind:from->to`.
    ///
    /// - Throws: ``ProtocolError`` when the kind or an endpoint is blank.
    public static func relationshipID(_ kind: String, from: String, to: String) throws -> String {
        guard !kind.isBlank, !from.isBlank, !to.isBlank else {
            throw ProtocolError("A relationship's ID needs its kind and both endpoints")
        }
        return "\(kind):\(from)->\(to)"
    }

    /// The entities drawn, in order of ID.
    public var drawnEntities: [Entity] {
        entities.values.sorted { Order.utf16($0.id, $1.id) }
    }

    /// The relationships drawn, in order of ID.
    public var drawnRelationships: [Relationship] {
        relationships.values.sorted { Order.utf16($0.id, $1.id) }
    }

    /// The extraction of the items drawn, in `schema`.
    public func extraction(schema: String = Contract.defaultSchema) -> Extraction {
        Extraction(schema: schema, entities: drawnEntities, relationships: drawnRelationships)
    }
}

/// A namespace a team's extractor draws its items in, apart from the built-in's: lowercase letters and digits in
/// hyphen-separated words, starting with a letter, and not one the built-in reserves.
public struct ExtensionNamespace: Hashable, Sendable {
    /// The namespace.
    public let name: String

    /// The namespace `name`.
    ///
    /// - Throws: ``ProtocolError`` when it isn't a namespace's name, or the built-in reserves it.
    public init(_ name: String, reserved: [String] = []) throws {
        let words = name.split(separator: "-", omittingEmptySubsequences: false)
        let lowercase = words.allSatisfy { word in
            !word.isEmpty && word.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) }
        }
        guard lowercase, let first = name.unicodeScalars.first, ("a"..."z").contains(first) else {
            throw ProtocolError(
                "\(Words.quoted(name)) isn't a namespace: it's lowercase letters and digits in hyphen-separated "
                    + "words, starting with a letter")
        }
        if reserved.contains(where: { $0.isExactly(name) }) {
            throw ProtocolError("The namespace \(Words.quoted(name)) is reserved by the built-in")
        }
        self.name = name
    }

    /// The ID of `key` in this namespace: `<namespace>:<key>`.
    ///
    /// - Throws: ``ProtocolError`` when `key` is empty.
    public func id(_ key: String) throws -> String {
        guard !key.isEmpty else {
            throw ProtocolError("An ID in the namespace \(name) needs a nonempty key")
        }
        return "\(name):\(key)"
    }
}

extension String {
    /// Whether the string is empty or white space alone.
    var isBlank: Bool {
        allSatisfy(\.isWhitespace)
    }
}
