/// How the SDK names values in its messages, in JSON's terms, so every SDK says the same
/// (packages/schemas/fixtures/sdk/protocol.json), and how it fills the shared messages.
enum Words {
    /// A shared message with each `{placeholder}` filled, in one pass, as every SDK fills them: a value is never read
    /// for placeholders of its own, and a placeholder with no value stays as written.
    static func say(_ template: String, _ values: [String: String] = [:]) -> String {
        var said = ""
        var rest = Substring(template)
        while let open = rest.firstIndex(of: "{"),
            let close = rest[rest.index(after: open)...].firstIndex(of: "}")
        {
            said += rest[..<open]
            let name = String(rest[rest.index(after: open)..<close])
            said += values[name] ?? String(rest[open...close])
            rest = rest[rest.index(after: close)...]
        }
        return said + rest
    }

    /// `value` as JSON, for messages; nil as JSON's null.
    static func quoted(_ value: JSONValue?) -> String {
        value.map(JSONWriter.write) ?? "null"
    }

    /// `value` as a JSON string, for messages; nil as JSON's null.
    static func quoted(_ value: String?) -> String {
        value.map(JSONWriter.quoted) ?? "null"
    }

    /// `noun` with its indefinite article.
    static func article(_ noun: String) -> String {
        guard let first = noun.first else { return "a " }
        return ("aeiouAEIOU".contains(first) ? "an " : "a ") + noun
    }
}
