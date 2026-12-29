/// A located message: a warning the extractor reports, or the first error a failure names. Its `path` is relative to
/// the project, and its `line` and `column` count from 1.
public struct Diagnostic: Hashable, Sendable {
    /// What happened.
    public var message: String
    /// The file it is about, relative to the project.
    public var path: String?
    /// Its line, from 1.
    public var line: Int?
    /// Its column, from 1.
    public var column: Int?
    /// The tool's code for it (`CS0103`).
    public var code: String?

    /// A diagnostic of `message`, at `path`, `line` and `column` when given, with the tool's `code`.
    public init(_ message: String, path: String? = nil, line: Int? = nil, column: Int? = nil, code: String? = nil) {
        self.message = message
        self.path = path
        self.line = line
        self.column = column
        self.code = code
    }

    /// The diagnostic `json` writes: a message alone, or an object with a `message` and the optional `path`, `line`,
    /// `column` and `code`, as the protocol writes one. `label` (`A warning`) names it in what an error says is wrong.
    ///
    /// - Throws: ``ProtocolError`` when it is neither, its message is missing or blank, or a field has another type.
    public init(json: JSONValue, label: String = "A diagnostic") throws {
        let decoded: Diagnostic
        if case .string(let message) = json {
            decoded = Diagnostic(message)
        } else if case .object(let object) = json {
            guard case .string(let message)? = object["message"] else {
                throw ProtocolError(
                    Words.say(
                        Messages.diagnosticNeedsMessage,
                        ["label": label, "message": Words.quoted(object["message"])]))
            }
            decoded = Diagnostic(
                message,
                path: try Diagnostic.text(object, "path", label),
                line: try Diagnostic.whole(object, "line", label),
                column: try Diagnostic.whole(object, "column", label),
                code: try Diagnostic.text(object, "code", label)
            )
        } else {
            throw ProtocolError(Words.say(Messages.diagnosticNotObject, ["label": label, "kind": json.described]))
        }
        self = try decoded.checked(label)
    }

    private static func text(_ object: JSONObject, _ field: String, _ label: String) throws -> String? {
        switch object[field] {
        case nil, .null: return nil
        case .string(let text): return text
        case let value?:
            throw ProtocolError(
                Words.say(
                    Messages.diagnosticFieldNotString, ["label": label, "field": field, "value": Words.quoted(value)]))
        }
    }

    private static func whole(_ object: JSONObject, _ field: String, _ label: String) throws -> Int? {
        switch object[field] {
        case nil, .null: return nil
        case .number(let number) where (number.intValue ?? 0) >= 1: return number.intValue
        case let value?:
            throw ProtocolError(
                Words.say(
                    Messages.diagnosticFieldNotPositive, ["label": label, "field": field, "value": Words.quoted(value)])
            )
        }
    }

    /// The diagnostic as the protocol writes it.
    public var json: JSONObject {
        var json: JSONObject = ["message": .string(message)]
        if let path { json["path"] = .string(path) }
        if let line { json["line"] = .number(JSONNumber(line)) }
        if let column { json["column"] = .number(JSONNumber(column)) }
        if let code { json["code"] = .string(code) }
        return json
    }

    /// The diagnostic checked as `label` (`A warning`) needs it: a message that isn't blank, and positions from 1.
    func checked(_ label: String) throws -> Diagnostic {
        if message.allSatisfy(\.isWhitespace) {
            throw ProtocolError(
                Words.say(Messages.diagnosticNeedsMessage, ["label": label, "message": Words.quoted(message)]))
        }
        for (field, value) in [("line", line), ("column", column)] {
            if let value, value < 1 {
                throw ProtocolError(
                    Words.say(
                        Messages.diagnosticFieldNotPositive, ["label": label, "field": field, "value": String(value)]))
            }
        }
        return self
    }
}

extension Diagnostic: CustomStringConvertible {
    /// `path:line:column code: message`, with what it has of those.
    public var description: String {
        var location = path
        if let found = location, let line {
            location = column.map { "\(found):\(line):\($0)" } ?? "\(found):\(line)"
        }
        switch (location, code) {
        case (let location?, let code?): return "\(location) \(code): \(message)"
        case (let location?, nil): return "\(location): \(message)"
        case (nil, let code?): return "\(code): \(message)"
        case (nil, nil): return message
        }
    }
}

extension Diagnostic: ExpressibleByStringLiteral {
    public init(stringLiteral message: String) {
        self.init(message)
    }
}
