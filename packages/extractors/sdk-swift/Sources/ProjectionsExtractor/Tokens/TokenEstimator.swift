import Foundation

/// One token estimator version's weight table, read once: its character classes, common words and each family's costs.
final class TokenEstimator: Sendable {
    /// A table's costs: of a term of each length, then of each character beyond them, in thousandths of a token.
    struct Costs: Sendable {
        let lengths: [Int]
        let beyond: Int
    }

    /// A range of counts, or of thousandths a count is scaled by.
    struct Range: Sendable {
        let low: Int
        let high: Int
    }

    /// A model family: its costs per table, and its measured range, or the families whose ranges it spans.
    struct Family: Sendable {
        let name: String
        let range: Range?
        let spans: [String]?
        let costs: [Costs]
    }

    private struct ClassRange: Sendable {
        let first: UInt32
        let last: UInt32
        let charClass: Int
    }

    let version: String
    let scripts: [String]
    let common: Set<ExactString>
    private let other: Int
    private let ranges: [ClassRange]
    private let defaultFamily: String
    private let families: [String: Family]

    /// Every version's table, read when first used.
    private static let read: [String: TokenEstimator] = {
        var read: [String: TokenEstimator] = [:]
        for (version, json) in TokenWeights.tables {
            read[version] = try? TokenEstimator(version, JSONValue.parse(json).objectValue ?? JSONObject())
        }
        return read
    }()

    private init(_ version: String, _ table: JSONObject) throws {
        self.version = version
        let scripts = TokenEstimator.strings(table["scripts"])
        self.scripts = scripts
        other = TokenClasses.ofScript(scripts.firstIndex(of: "other") ?? -1)
        ranges = (table.array("classes") ?? []).map { entry in
            let parts = TokenEstimator.strings(entry)
            let named = TokenClasses.named[parts[2]] ?? TokenClasses.ofScript(scripts.firstIndex(of: parts[2]) ?? -1)
            return ClassRange(
                first: UInt32(parts[0], radix: 16) ?? 0, last: UInt32(parts[1], radix: 16) ?? 0, charClass: named)
        }
        common = Set((table.string("common") ?? "").split(separator: " ").map { ExactString(String($0)) })
        defaultFamily = table.string("default") ?? ""
        let tableNames = TokenClasses.fixedTables + scripts
        var families: [String: Family] = [:]
        for (name, column) in table.object("families") ?? JSONObject() {
            families[name] = try TokenEstimator.family(version, name, column.objectValue ?? JSONObject(), tableNames)
        }
        self.families = families
    }

    /// The table of `version`.
    static func named(_ version: String) throws -> TokenEstimator {
        guard let table = read[version] else {
            throw ProtocolError(
                "unknown token estimator \(Words.quoted(version)); expected one of \(Tokens.estimators.joined(separator: ", "))"
            )
        }
        return table
    }

    /// The class of the code point `code`: ASCII's by its kind, any other by the table's ranges, else `other`'s.
    func classOf(_ code: UInt32) -> Int {
        if code < TokenClasses.firstNonASCII {
            return TokenEstimator.asciiClass(code)
        }
        var low = 0
        var high = ranges.count
        while low < high {
            let middle = (low + high) / 2
            if ranges[middle].last < code {
                low = middle + 1
            } else {
                high = middle
            }
        }
        return low < ranges.count && ranges[low].first <= code ? ranges[low].charClass : other
    }

    private static func asciiClass(_ c: UInt32) -> Int {
        switch c {
        case 0x41...0x5A: TokenClasses.upper
        case 0x61...0x7A: TokenClasses.lower
        case 0x30...0x39: TokenClasses.digit
        case 0x20: TokenClasses.space
        case 0x0A, 0x0D: TokenClasses.newline
        case 0x09, 0x0B, 0x0C: TokenClasses.blank
        default: TokenClasses.punct
        }
    }

    /// The family `name`, or the table's default when nil.
    func family(_ name: String?) throws -> Family {
        let chosen = name ?? defaultFamily
        if let column = families[chosen] {
            return column
        }
        let known = families.keys.sorted(by: Order.utf16).joined(separator: ", ")
        throw ProtocolError(
            "unknown token family \(Words.quoted(chosen)) in estimator \(version); expected one of \(known)")
    }

    private static func family(_ version: String, _ name: String, _ column: JSONObject, _ tableNames: [String]) throws
        -> Family
    {
        let costs = try tableNames.map { table in
            guard let entry = column.object("tables")?.object(table) else {
                throw ProtocolError("token estimator \(version): \(name) has no \(table) table")
            }
            return Costs(lengths: (entry.array("lengths") ?? []).map(number), beyond: number(entry["beyond"]))
        }
        let range = column.object("range").map { Range(low: number($0["low"]), high: number($0["high"])) }
        let spans = column.array("spans").map { _ in strings(column["spans"]) }
        return Family(name: name, range: range, spans: spans, costs: costs)
    }

    private static func strings(_ value: JSONValue?) -> [String] {
        (value?.arrayValue ?? []).map { $0.stringValue ?? "" }
    }

    private static func number(_ value: JSONValue?) -> Int {
        value?.numberValue?.intValue ?? 0
    }
}
