/// What a generated value (a summary, a description a model wrote) was generated from: named parts, each kept as its
/// SHA-256 unless it is kept verbatim (`model`, by default), so the runner reuses the stored value for an equal basis
/// without holding the inputs. Its ``digest`` names it.
public struct Basis: Hashable, Sendable {
    /// The basis as the extraction records it: each part's name, and its value or `sha256:` digest.
    public let json: JSONObject

    /// The basis's digest, `sha256:` and the SHA-256 of its canonical JSON: what the generation store keys it by.
    public let digest: String

    /// The part kept verbatim unless the basis names others.
    public static let model = "model"

    /// The longest a part's name may be.
    private static let maxPartNameLength = 64

    /// The basis of `parts`, each a string, hashed unless named in `verbatim`.
    ///
    /// - Throws: ``ProtocolError`` when it has no parts or more than ``Contract/maxBasisParts``, a part's name isn't a
    ///   letter then up to 63 letters, digits, `_` or `-`, a part kept verbatim isn't a nonempty string of at most
    ///   ``Contract/maxBasisPartBytes`` bytes, or a part holds a number no finite double can (``JSONValue/canonicalJSON``).
    public init(_ parts: KeyValuePairs<String, String>, verbatim: Set<String> = [Basis.model]) throws {
        try self.init(json: JSONObject(parts.map { ($0.key, JSONValue.string($0.value)) }), verbatim: verbatim)
    }

    /// The basis of `parts`, each any JSON value, hashed (a string's text, any other value's canonical JSON) unless
    /// named in `verbatim`.
    ///
    /// - Throws: ``ProtocolError`` as ``init(_:verbatim:)`` does.
    public init(json parts: JSONObject, verbatim: Set<String> = [Basis.model]) throws {
        guard parts.count > 0, parts.count <= Contract.maxBasisParts else {
            throw ProtocolError(
                Words.say(
                    Messages.basisPartCount,
                    ["maxBasisParts": String(Contract.maxBasisParts), "count": String(parts.count)]
                )
            )
        }
        var basis = JSONObject()
        for (name, value) in parts {
            guard Basis.isPartName(name) else {
                throw ProtocolError(Words.say(Messages.basisPartName, ["name": Words.quoted(name)]))
            }
            basis[name] = .string(verbatim.contains(name) ? try Basis.verbatim(name, value) : try Basis.hashed(value))
        }
        json = basis
        digest = Basis.sha256(try JSONValue.object(basis).canonicalJSON)
    }

    /// `sha256:` and the SHA-256 of `text`'s UTF-8.
    static func sha256(_ text: String) -> String {
        "sha256:" + SHA256.hex(text.utf8)
    }

    private static func isPartName(_ name: String) -> Bool {
        let scalars = Array(name.unicodeScalars)
        guard let first = scalars.first, scalars.count <= maxPartNameLength, first.isASCIILetter else { return false }
        return scalars.dropFirst().allSatisfy { $0.isASCIILetter || ("0"..."9").contains($0) || $0 == "_" || $0 == "-" }
    }

    private static func verbatim(_ name: String, _ value: JSONValue) throws -> String {
        if case .string(let text) = value, !text.isEmpty, text.utf8.count <= Contract.maxBasisPartBytes {
            return text
        }
        throw ProtocolError(
            Words.say(
                Messages.basisVerbatimPart, ["name": name, "maxBasisPartBytes": String(Contract.maxBasisPartBytes)])
        )
    }

    private static func hashed(_ value: JSONValue) throws -> String {
        if case .string(let text) = value {
            return sha256(text)
        }
        return sha256(try value.canonicalJSON)
    }
}

extension Unicode.Scalar {
    fileprivate var isASCIILetter: Bool {
        ("a"..."z").contains(self) || ("A"..."Z").contains(self)
    }
}

extension JSONValue {
    /// This value as canonical JSON (RFC 8785): an object's members in UTF-16 code unit order, numbers as JavaScript
    /// writes them, no white space. What a basis hashes, so every SDK's digest of a value is the same.
    ///
    /// - Throws: ``ProtocolError`` when it holds a number no finite double can (`1e400`), which RFC 8785 can't write.
    public var canonicalJSON: String {
        get throws {
            var text = ""
            try canonical(into: &text)
            return text
        }
    }

    private func canonical(into text: inout String) throws {
        switch self {
        case .object(let object):
            text += "{"
            for (index, name) in object.keys.sorted(by: Order.utf16).enumerated() {
                if index > 0 { text += "," }
                JSONWriter.quote(name, to: &text)
                text += ":"
                try (object[name] ?? .null).canonical(into: &text)
            }
            text += "}"
        case .array(let items):
            text += "["
            for (index, item) in items.enumerated() {
                if index > 0 { text += "," }
                try item.canonical(into: &text)
            }
            text += "]"
        case .number(let number):
            let value = number.doubleValue
            guard value.isFinite else {
                throw ProtocolError(Words.say(Messages.numberNotFinite, ["value": number.text]))
            }
            text += JSONNumber(value).text
        default:
            JSONWriter.write(self, to: &text)
        }
    }
}
