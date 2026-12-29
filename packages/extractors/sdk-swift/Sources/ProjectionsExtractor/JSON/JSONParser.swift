/// JSON that isn't one well-formed JSON value, and where it stops being one.
public struct JSONParseError: Error, Hashable, Sendable {
    /// What is wrong, and where: `Unexpected end of JSON at byte 21`.
    public let message: String
    /// The offset of the byte where it is wrong.
    public let offset: Int
}

extension JSONParseError: CustomStringConvertible {
    public var description: String {
        message
    }
}

/// A strict JSON parser (RFC 8259), as the Engine reads JSON: one value, an object's member named once, UTF-8 that is
/// well formed, numbers kept as written. A `\u` escape of a lone surrogate, which a Swift string can't hold, is U+FFFD.
struct JSONParser {
    let bytes: [UInt8]
    var at = 0

    /// The deepest arrays and objects nest: past it, a document is refused, as the other SDKs refuse it.
    private static let maxDepth = 512

    /// An array or object being read: what it holds so far, and an object's member whose value comes next. The parser
    /// keeps them on a stack of its own rather than recursing, so nesting never exhausts a thread's stack, which is
    /// 1 MB on Windows.
    private enum Container {
        case array([JSONValue])
        case object(JSONObject, member: String)
    }

    private init(_ bytes: [UInt8]) {
        self.bytes = bytes
    }

    static func parse(_ bytes: [UInt8]) throws(JSONParseError) -> JSONValue {
        var parser = JSONParser(bytes)
        // A byte order mark isn't JSON's whitespace: the Engine refuses one, and so does this.
        parser.skipWhitespace()
        let value = try parser.value()
        parser.skipWhitespace()
        guard parser.at == bytes.count else {
            throw parser.error("Unexpected \(parser.shown) after the JSON value")
        }
        return value
    }

    private var shown: String {
        guard at < bytes.count else { return "end of JSON" }
        let byte = bytes[at]
        if byte >= 0x20, byte < 0x7f {
            return "character '\(Character(Unicode.Scalar(byte)))'"
        }
        return "byte 0x\(String(byte, radix: 16, uppercase: true))"
    }

    func error(_ message: String) -> JSONParseError {
        JSONParseError(message: "\(message) at byte \(at)", offset: at)
    }

    private mutating func skipWhitespace() {
        while at < bytes.count {
            switch bytes[at] {
            case UInt8(ascii: " "), UInt8(ascii: "\t"), UInt8(ascii: "\n"), UInt8(ascii: "\r"): at += 1
            default: return
            }
        }
    }

    private mutating func value() throws(JSONParseError) -> JSONValue {
        var open: [Container] = []
        reading: while true {
            guard at < bytes.count else { throw error("Unexpected end of JSON") }
            var read: JSONValue
            switch bytes[at] {
            case UInt8(ascii: "{"):
                try opening(open.count)
                skipWhitespace()
                if at < bytes.count, bytes[at] == UInt8(ascii: "}") {
                    at += 1
                    read = .object(JSONObject())
                } else {
                    open.append(.object(JSONObject(), member: try member(of: JSONObject())))
                    continue reading
                }
            case UInt8(ascii: "["):
                try opening(open.count)
                skipWhitespace()
                if at < bytes.count, bytes[at] == UInt8(ascii: "]") {
                    at += 1
                    read = .array([])
                } else {
                    open.append(.array([]))
                    continue reading
                }
            default:
                read = try scalar()
            }
            // The value read goes into the container it's in, which it may end, and so on outward.
            while let container = open.popLast() {
                skipWhitespace()
                switch container {
                case .array(var items):
                    items.append(read)
                    if try more("]", in: "an array") {
                        open.append(.array(items))
                        continue reading
                    }
                    read = .array(items)
                case .object(var object, let name):
                    object[name] = read
                    if try more("}", in: "an object") {
                        open.append(.object(object, member: try member(of: object)))
                        continue reading
                    }
                    read = .object(object)
                }
            }
            return read
        }
    }

    /// A value that is no array or object.
    private mutating func scalar() throws(JSONParseError) -> JSONValue {
        switch bytes[at] {
        case UInt8(ascii: "\""): return .string(try string())
        case UInt8(ascii: "t"): return try literal("true", .bool(true))
        case UInt8(ascii: "f"): return try literal("false", .bool(false))
        case UInt8(ascii: "n"): return try literal("null", .null)
        case UInt8(ascii: "-"), UInt8(ascii: "0")...UInt8(ascii: "9"): return .number(try number())
        default: throw error("Unexpected \(shown)")
        }
    }

    /// Steps into an array or object `depth` containers deep, refusing one past ``maxDepth``.
    private mutating func opening(_ depth: Int) throws(JSONParseError) {
        if depth + 1 > JSONParser.maxDepth {
            throw error("JSON nested more than \(JSONParser.maxDepth) deep")
        }
        at += 1
    }

    /// Whether a container goes on after a value, past its `,`, or ends, past its `closing` bracket.
    private mutating func more(_ closing: Character, in container: String) throws(JSONParseError) -> Bool {
        guard at < bytes.count else { throw error("Unexpected end of JSON") }
        if bytes[at] == UInt8(ascii: ",") {
            at += 1
            skipWhitespace()
            return true
        } else if bytes[at] == closing.asciiValue {
            at += 1
            return false
        } else {
            throw error("Expected ',' or '\(closing)' in \(container), not \(shown)")
        }
    }

    /// The next member's name in `object`, through its `:` and the white space after it.
    private mutating func member(of object: JSONObject) throws(JSONParseError) -> String {
        skipWhitespace()
        guard at < bytes.count, bytes[at] == UInt8(ascii: "\"") else {
            throw error("Expected a member's name, not \(shown)")
        }
        let start = at
        let name = try string()
        if object.contains(name) {
            at = start
            throw error("Duplicate member \(JSONWriter.quoted(name))")
        }
        skipWhitespace()
        guard at < bytes.count, bytes[at] == UInt8(ascii: ":") else {
            throw error("Expected ':' after a member's name, not \(shown)")
        }
        at += 1
        skipWhitespace()
        return name
    }

    private mutating func literal(_ word: String, _ value: JSONValue) throws(JSONParseError) -> JSONValue {
        let expected = Array(word.utf8)
        guard bytes.count - at >= expected.count, Array(bytes[at..<at + expected.count]) == expected else {
            throw error("Unexpected \(shown)")
        }
        at += expected.count
        return value
    }

    private mutating func number() throws(JSONParseError) -> JSONNumber {
        let start = at
        while at < bytes.count, JSONParser.numberByte(bytes[at]) {
            at += 1
        }
        let text = Array(bytes[start..<at])
        guard JSONNumber.isNumber(text) else {
            at = start
            throw error("Invalid number")
        }
        return JSONNumber(checked: String(decoding: text, as: UTF8.self))
    }

    private static func numberByte(_ byte: UInt8) -> Bool {
        switch byte {
        case UInt8(ascii: "0")...UInt8(ascii: "9"), UInt8(ascii: "-"), UInt8(ascii: "+"), UInt8(ascii: "."),
            UInt8(ascii: "e"), UInt8(ascii: "E"):
            true
        default:
            false
        }
    }
}
