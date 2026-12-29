/// A JSON object: its members by name, in the order they were added (as JavaScript keeps them), each name once.
/// Objects compare as JSON's do, by their members whatever their order.
public struct JSONObject: Sendable {
    private var names: [String] = []
    private var values: [ExactString: JSONValue] = [:]

    /// An empty object.
    public init() {}

    /// The object of `members`, in their order; a name given twice keeps its first place and its last value.
    public init(_ members: some Sequence<(String, JSONValue)>) {
        for (name, value) in members {
            self[name] = value
        }
    }

    /// The member named `name`; setting nil removes it, and setting one it has keeps its place.
    public subscript(name: String) -> JSONValue? {
        get { values[ExactString(name)] }
        set {
            guard let newValue else {
                removeValue(forKey: name)
                return
            }
            if values.updateValue(newValue, forKey: ExactString(name)) == nil {
                names.append(name)
            }
        }
    }

    /// The members' names, in order.
    public var keys: [String] {
        names
    }

    /// How many members it has.
    public var count: Int {
        names.count
    }

    /// Whether it has no members.
    public var isEmpty: Bool {
        names.isEmpty
    }

    /// Whether it has a member named `name`, null included.
    public func contains(_ name: String) -> Bool {
        values[ExactString(name)] != nil
    }

    /// Removes the member named `name`, returning its value.
    @discardableResult
    public mutating func removeValue(forKey name: String) -> JSONValue? {
        guard let removed = values.removeValue(forKey: ExactString(name)) else { return nil }
        names.removeAll { $0.isExactly(name) }
        return removed
    }

    /// Removes every member.
    public mutating func removeAll() {
        names.removeAll()
        values.removeAll()
    }

    /// The member `name` as a string, or nil when it is absent or another kind.
    public func string(_ name: String) -> String? {
        self[name]?.stringValue
    }

    /// The member `name` as an object, or nil when it is absent or another kind.
    public func object(_ name: String) -> JSONObject? {
        self[name]?.objectValue
    }

    /// The member `name` as an array, or nil when it is absent or another kind.
    public func array(_ name: String) -> [JSONValue]? {
        self[name]?.arrayValue
    }
}

extension JSONObject: Sequence {
    public func makeIterator() -> AnyIterator<(key: String, value: JSONValue)> {
        var at = names.makeIterator()
        let values = values
        return AnyIterator {
            guard let name = at.next(), let value = values[ExactString(name)] else { return nil }
            return (key: name, value: value)
        }
    }
}

extension JSONObject: Hashable {
    public static func == (left: JSONObject, right: JSONObject) -> Bool {
        left.values == right.values
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(values)
    }
}

extension JSONObject: ExpressibleByDictionaryLiteral {
    public init(dictionaryLiteral elements: (String, JSONValue)...) {
        self.init(elements)
    }
}

extension JSONObject: CustomStringConvertible {
    public var description: String {
        JSONValue.object(self).json
    }
}

extension JSONObject: Codable {
    public init(from decoder: any Decoder) throws {
        if let reader = decoder as? JSONValueDecoding {
            guard case .object(let object) = reader.value else {
                throw DecodingError.typeMismatch(
                    JSONObject.self,
                    DecodingError.Context(
                        codingPath: decoder.codingPath,
                        debugDescription: "Expected an object, not \(reader.value.described)")
                )
            }
            self = object
            return
        }
        let container = try decoder.container(keyedBy: AnyCodingKey.self)
        self.init()
        for key in container.allKeys {
            self[key.stringValue] = try container.decode(JSONValue.self, forKey: key)
        }
    }

    public func encode(to encoder: any Encoder) throws {
        if let writer = encoder as? JSONValueEncoding {
            writer.store(.object(self))
            return
        }
        var container = encoder.container(keyedBy: AnyCodingKey.self)
        for (name, value) in self {
            try container.encode(value, forKey: AnyCodingKey(name))
        }
    }
}

/// A coding key for any member's name: what an object with names no type declares is read and written with.
public struct AnyCodingKey: CodingKey, Hashable, Sendable, ExpressibleByStringLiteral {
    public let stringValue: String
    public let intValue: Int?

    /// The key `name`.
    public init(_ name: String) {
        stringValue = name
        intValue = nil
    }

    public init(stringValue: String) {
        self.init(stringValue)
    }

    public init(stringLiteral name: String) {
        self.init(name)
    }

    public init(intValue: Int) {
        stringValue = String(intValue)
        self.intValue = intValue
    }
}
