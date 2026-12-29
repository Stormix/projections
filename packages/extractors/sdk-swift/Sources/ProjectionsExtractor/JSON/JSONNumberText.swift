// How JSON numbers are written: as JavaScript writes a `Double`, and checked against JSON's grammar.
extension JSONNumber {
    /// `value` as ECMAScript's Number::toString writes it, from Swift's shortest round-trip digits.
    static func javaScript(_ value: Double) -> String {
        if value == 0 {
            return "0"
        }
        let negative = value < 0
        let written = String(describing: abs(value))
        let parts = written.split(separator: "e", maxSplits: 1)
        let mantissa = parts[0]
        let exponent = parts.count > 1 ? Int(parts[1]) ?? 0 : 0
        let point =
            mantissa.firstIndex(of: ".").map { mantissa.distance(from: mantissa.startIndex, to: $0) } ?? mantissa.count
        var digits = Array(mantissa.filter { $0 != "." })
        // The decimal point's position after the digits' first, as ECMAScript's n.
        var n = point + exponent
        while digits.count > 1, digits.first == "0" {
            digits.removeFirst()
            n -= 1
        }
        while digits.count > 1, digits.last == "0" {
            digits.removeLast()
        }
        let k = digits.count
        let text = String(digits)
        var result: String
        if k <= n, n <= JSONNumber.maxPlainExponent {
            result = text + String(repeating: "0", count: n - k)
        } else if 0 < n, n <= JSONNumber.maxPlainExponent {
            result = String(digits[..<n]) + "." + String(digits[n...])
        } else if JSONNumber.minPlainExponent < n, n <= 0 {
            result = "0." + String(repeating: "0", count: -n) + text
        } else {
            let power = n - 1
            let sign = power < 0 ? "-" : "+"
            let head = k == 1 ? text : String(digits[0]) + "." + String(digits[1...])
            result = head + "e" + sign + String(abs(power))
        }
        return negative ? "-" + result : result
    }

    /// The largest decimal exponent ECMAScript writes without `e`.
    static let maxPlainExponent = 21
    /// The exponent above which ECMAScript writes a small number as `0.000…` rather than with `e`.
    static let minPlainExponent = -6

    /// Whether `bytes` are one number in JSON's grammar.
    static func isNumber(_ bytes: [UInt8]) -> Bool {
        var at = 0
        func digits() -> Int {
            let start = at
            while at < bytes.count, (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(bytes[at]) {
                at += 1
            }
            return at - start
        }
        if at < bytes.count, bytes[at] == UInt8(ascii: "-") {
            at += 1
        }
        if at < bytes.count, bytes[at] == UInt8(ascii: "0") {
            at += 1
        } else if digits() == 0 {
            return false
        }
        if at < bytes.count, bytes[at] == UInt8(ascii: ".") {
            at += 1
            if digits() == 0 { return false }
        }
        if at < bytes.count, bytes[at] == UInt8(ascii: "e") || bytes[at] == UInt8(ascii: "E") {
            at += 1
            if at < bytes.count, bytes[at] == UInt8(ascii: "+") || bytes[at] == UInt8(ascii: "-") {
                at += 1
            }
            if digits() == 0 { return false }
        }
        return at == bytes.count
    }
}
