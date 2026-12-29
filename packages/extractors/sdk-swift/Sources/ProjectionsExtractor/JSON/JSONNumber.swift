/// A JSON number, kept as the text it was written with, so a number read is written again exactly, however many digits
/// it has. Numbers compare by value: `1`, `1.0` and `1e0` are equal.
public struct JSONNumber: Hashable, Sendable {
    /// The number as JSON writes it.
    public let text: String

    /// The number `value`, as JavaScript writes it.
    public init(_ value: Int) {
        text = String(value)
    }

    /// The number `value`, as JavaScript writes it (`1e+21`, `0.000001`, `100`): its shortest digits that read back as
    /// it. JSON has no infinity or NaN, so `value` must be finite.
    public init(_ value: Double) {
        precondition(value.isFinite, Words.say(Messages.numberNotFinite, ["value": String(describing: value)]))
        text = JSONNumber.javaScript(value)
    }

    /// The number `text` writes, when it is one in JSON's grammar; else nil.
    public init?(text: String) {
        guard JSONNumber.isNumber(Array(text.utf8)) else { return nil }
        self.text = text
    }

    /// `text`, already checked as a JSON number.
    init(checked text: String) {
        self.text = text
    }

    /// The number as a `Double`, the nearest one when it has more digits than one holds.
    public var doubleValue: Double {
        Double(text) ?? 0
    }

    /// The number as an `Int` when it is a whole number an `Int` holds exactly (`3`, `3.0`, `3e0`); else nil.
    public var intValue: Int? {
        if let whole = Int(text) {
            return whole
        }
        let value = doubleValue
        guard value.rounded() == value, abs(value) < JSONNumber.exactIntegers else { return nil }
        return Int(value)
    }

    public static func == (left: JSONNumber, right: JSONNumber) -> Bool {
        if let a = Int(left.text), let b = Int(right.text) {
            return a == b
        }
        return left.doubleValue == right.doubleValue
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(doubleValue)
    }

    /// The magnitude below which every whole `Double` is exact: 2^53.
    private static let exactIntegers = 9_007_199_254_740_992.0
}

extension JSONNumber: ExpressibleByIntegerLiteral {
    public init(integerLiteral value: Int) {
        self.init(value)
    }
}

extension JSONNumber: ExpressibleByFloatLiteral {
    public init(floatLiteral value: Double) {
        self.init(value)
    }
}

extension JSONNumber: CustomStringConvertible {
    public var description: String {
        text
    }
}

extension JSONNumber: Codable {
    public init(from decoder: any Decoder) throws {
        if let reader = decoder as? JSONValueDecoding {
            guard case .number(let number) = reader.value else {
                throw DecodingError.typeMismatch(
                    JSONNumber.self,
                    DecodingError.Context(
                        codingPath: decoder.codingPath,
                        debugDescription: "Expected a number, not \(reader.value.described)")
                )
            }
            self = number
            return
        }
        let container = try decoder.singleValueContainer()
        if let whole = try? container.decode(Int.self) {
            self.init(whole)
        } else {
            self.init(try container.decode(Double.self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        if let writer = encoder as? JSONValueEncoding {
            writer.store(.number(self))
            return
        }
        var container = encoder.singleValueContainer()
        if let whole = Int(text) {
            try container.encode(whole)
        } else {
            try container.encode(doubleValue)
        }
    }
}
