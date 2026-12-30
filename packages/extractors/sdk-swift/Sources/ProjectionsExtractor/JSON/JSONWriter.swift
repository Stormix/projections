/// Writes JSON as JavaScript's `JSON.stringify` does, compact: an object's members in their order, a number as its
/// text, and a string with only `"`, `\` and the control characters escaped.
enum JSONWriter {
    static func write(_ value: JSONValue) -> String {
        var output = ""
        write(value, to: &output)
        return output
    }

    static func write(_ value: JSONValue, to output: inout String) {
        switch value {
        case .null: output += "null"
        case .bool(let value): output += value ? "true" : "false"
        case .number(let value): output += value.text
        case .string(let value): quote(value, to: &output)
        case .array(let items):
            output += "["
            for (index, item) in items.enumerated() {
                if index > 0 { output += "," }
                write(item, to: &output)
            }
            output += "]"
        case .object(let object):
            output += "{"
            var first = true
            for (name, member) in object {
                if !first { output += "," }
                first = false
                quote(name, to: &output)
                output += ":"
                write(member, to: &output)
            }
            output += "}"
        }
    }

    /// `text` as a JSON string.
    static func quoted(_ text: String) -> String {
        var output = ""
        quote(text, to: &output)
        return output
    }

    static func quote(_ text: String, to output: inout String) {
        output += "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": output += "\\\""
            case "\\": output += "\\\\"
            case "\u{08}": output += "\\b"
            case "\u{0C}": output += "\\f"
            case "\n": output += "\\n"
            case "\r": output += "\\r"
            case "\t": output += "\\t"
            case "\u{00}"..."\u{1F}":
                let hex = String(scalar.value, radix: 16)
                output += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
            default:
                output.unicodeScalars.append(scalar)
            }
        }
        output += "\""
    }
}
