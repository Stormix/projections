/// An encoder writing a `JSONValue`, which a type that is JSON itself writes whole.
protocol JSONValueEncoding {
    func store(_ value: JSONValue)
}

/// Encodes `Encodable` types as a `JSONValue`: an object's members in the order they are encoded.
enum JSONValueEncoder {
    static func encode(_ value: some Encodable) throws -> JSONValue {
        let node = Node()
        try value.encode(to: ValueEncoder(node: node, codingPath: []))
        return node.value
    }
}

/// A value being encoded: written whole, or an object or array its containers fill.
private final class Node {
    enum Content {
        case value(JSONValue)
        case object([(String, Node)])
        case array([Node])
    }

    var content: Content = .value(.object(JSONObject()))
    /// An object's members by name, exactly, so finding one takes constant time, whatever its size.
    private var named: [ExactString: Node] = [:]

    var value: JSONValue {
        switch content {
        case .value(let value): value
        case .object(let members): .object(JSONObject(members.map { ($0.0, $0.1.value) }))
        case .array(let items): .array(items.map(\.value))
        }
    }

    func member(_ name: String) -> Node {
        let key = ExactString(name)
        if case .object(var members) = content {
            if let existing = named[key] {
                return existing
            }
            let node = Node()
            // Released first, so appending doesn't copy every member already there.
            content = .value(.null)
            members.append((name, node))
            content = .object(members)
            named[key] = node
            return node
        }
        let node = Node()
        content = .object([(name, node)])
        named = [key: node]
        return node
    }

    func appended() -> Node {
        let node = Node()
        if case .array(var items) = content {
            // Released first, so appending doesn't copy every item already there: an extraction's 50,000 entities
            // would otherwise take quadratic time.
            content = .value(.null)
            items.append(node)
            content = .array(items)
        } else {
            content = .array([node])
        }
        return node
    }

    func asObject() {
        if case .object = content { return }
        content = .object([])
        named = [:]
    }

    func asArray() {
        if case .array = content { return }
        content = .array([])
    }
}

/// `value`, a number JSON holds, or the shared message for one it doesn't.
private func finite(_ value: Double, _ path: [any CodingKey]) throws -> JSONValue {
    guard value.isFinite else {
        throw EncodingError.invalidValue(
            value,
            EncodingError.Context(
                codingPath: path,
                debugDescription: Words.say(Messages.numberNotFinite, ["value": String(describing: value)]))
        )
    }
    return .number(JSONNumber(value))
}

private struct ValueEncoder: Encoder, JSONValueEncoding {
    let node: Node
    let codingPath: [any CodingKey]
    var userInfo: [CodingUserInfoKey: Any] { [:] }

    func store(_ value: JSONValue) {
        node.content = .value(value)
    }

    func container<Key: CodingKey>(keyedBy type: Key.Type) -> KeyedEncodingContainer<Key> {
        node.asObject()
        return KeyedEncodingContainer(KeyedNodes<Key>(node: node, codingPath: codingPath))
    }

    func unkeyedContainer() -> any UnkeyedEncodingContainer {
        node.asArray()
        return UnkeyedNodes(node: node, codingPath: codingPath)
    }

    func singleValueContainer() -> any SingleValueEncodingContainer {
        SingleNode(node: node, codingPath: codingPath)
    }
}

/// Encodes `value` into `node`: a scalar as itself, anything else through its own `encode(to:)`.
private func encode(_ value: some Encodable, into node: Node, _ path: [any CodingKey]) throws {
    switch value {
    case let flag as Bool: node.content = .value(.bool(flag))
    case let text as String: node.content = .value(.string(text))
    case let number as Double: node.content = .value(try finite(number, path))
    case let number as Float: node.content = .value(try finite(Double(number), path))
    case let number as Int: node.content = .value(.number(JSONNumber(number)))
    case let number as any BinaryInteger:
        node.content = .value(.number(JSONNumber(checked: String(describing: number))))
    default: try value.encode(to: ValueEncoder(node: node, codingPath: path))
    }
}

private struct KeyedNodes<Key: CodingKey>: KeyedEncodingContainerProtocol {
    let node: Node
    let codingPath: [any CodingKey]

    mutating func encodeNil(forKey key: Key) throws {
        node.member(key.stringValue).content = .value(.null)
    }

    mutating func encode<T: Encodable>(_ value: T, forKey key: Key) throws {
        try ProjectionsExtractor.encode(value, into: node.member(key.stringValue), codingPath + [key])
    }

    mutating func nestedContainer<NestedKey: CodingKey>(keyedBy keyType: NestedKey.Type, forKey key: Key)
        -> KeyedEncodingContainer<NestedKey>
    {
        let child = node.member(key.stringValue)
        child.asObject()
        return KeyedEncodingContainer(KeyedNodes<NestedKey>(node: child, codingPath: codingPath + [key]))
    }

    mutating func nestedUnkeyedContainer(forKey key: Key) -> any UnkeyedEncodingContainer {
        let child = node.member(key.stringValue)
        child.asArray()
        return UnkeyedNodes(node: child, codingPath: codingPath + [key])
    }

    mutating func superEncoder() -> any Encoder {
        ValueEncoder(node: node.member("super"), codingPath: codingPath)
    }

    mutating func superEncoder(forKey key: Key) -> any Encoder {
        ValueEncoder(node: node.member(key.stringValue), codingPath: codingPath + [key])
    }
}

private struct UnkeyedNodes: UnkeyedEncodingContainer {
    let node: Node
    let codingPath: [any CodingKey]

    var count: Int {
        if case .array(let items) = node.content { items.count } else { 0 }
    }

    private var path: [any CodingKey] { codingPath + [AnyCodingKey(intValue: count)] }

    mutating func encodeNil() throws {
        node.appended().content = .value(.null)
    }

    mutating func encode<T: Encodable>(_ value: T) throws {
        let at = path
        try ProjectionsExtractor.encode(value, into: node.appended(), at)
    }

    mutating func nestedContainer<NestedKey: CodingKey>(keyedBy keyType: NestedKey.Type)
        -> KeyedEncodingContainer<NestedKey>
    {
        let at = path
        let child = node.appended()
        child.asObject()
        return KeyedEncodingContainer(KeyedNodes<NestedKey>(node: child, codingPath: at))
    }

    mutating func nestedUnkeyedContainer() -> any UnkeyedEncodingContainer {
        let at = path
        let child = node.appended()
        child.asArray()
        return UnkeyedNodes(node: child, codingPath: at)
    }

    mutating func superEncoder() -> any Encoder {
        let at = path
        return ValueEncoder(node: node.appended(), codingPath: at)
    }
}

private struct SingleNode: SingleValueEncodingContainer {
    let node: Node
    let codingPath: [any CodingKey]

    mutating func encodeNil() throws {
        node.content = .value(.null)
    }

    mutating func encode<T: Encodable>(_ value: T) throws {
        try ProjectionsExtractor.encode(value, into: node, codingPath)
    }
}
