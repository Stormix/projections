import Foundation

/// The runner's generation store: the values generated before, by the path that declares them and their basis's
/// digest, so the same declared path and basis reuse the stored value rather than generating it again.
public struct Generations: Sendable {
    private struct Key: Hashable {
        let path: ExactString
        let digest: String
    }

    private let values: [Key: JSONValue]

    /// The store the request names (`generations`), read: empty when it names none or isn't UTF-8, and a line that isn't
    /// an entry is skipped, as the runner reads it.
    public static func read(from request: Request) -> Generations {
        read(file: request.json.object("generations")?.string("file"))
    }

    /// The store in `file`, JSON Lines of `{"path", "basis", "value"}`, read as ``read(from:)`` reads it.
    public static func read(file: String?) -> Generations {
        var values: [Key: JSONValue] = [:]
        guard let file, !file.isEmpty, let data = FileManager.default.contents(atPath: file) else {
            return Generations(values: values)
        }
        // A damaged byte must not decode to a replacement character that still parses: the store is read only whole.
        guard var text = String(validating: data, as: UTF8.self) else {
            return Generations(values: values)
        }
        // A byte order mark isn't JSON; the store is read past one, as .NET's reader does.
        if text.hasPrefix("\u{FEFF}") {
            text.removeFirst()
        }
        // Swift reads CRLF as one character, so a store with Windows line ends splits on it too.
        for line in text.split(omittingEmptySubsequences: true, whereSeparator: { $0 == "\n" || $0 == "\r\n" }) {
            guard let entry = (try? JSONValue.parse(String(line)))?.objectValue, let path = entry.string("path"),
                let digest = entry.string("basis"), let value = entry["value"]
            else {
                continue
            }
            values[Key(path: ExactString(path), digest: digest)] = value
        }
        return Generations(values: values)
    }

    /// How many values the store holds.
    public var count: Int {
        values.count
    }

    /// The value stored for `path` and `basis`, or nil.
    public func value(path: String, basis: Basis) -> JSONValue? {
        values[Key(path: ExactString(path), digest: basis.digest)]
    }

    /// The value stored for `path` and `basis`, or what `produce` generates when there is none.
    public func generate(path: String, basis: Basis, _ produce: () throws -> JSONValue) rethrows -> JSONValue {
        if let stored = value(path: path, basis: basis) {
            return stored
        }
        return try produce()
    }
}
