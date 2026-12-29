// JSON's strings, as the parser reads them: UTF-8 that is well formed, and each escape.
extension JSONParser {
    mutating func string() throws(JSONParseError) -> String {
        at += 1
        var scalars = String.UnicodeScalarView()
        var run = at
        func flush(_ end: Int) throws(JSONParseError) {
            guard run < end else { return }
            var decoder = UTF8()
            var iterator = bytes[run..<end].makeIterator()
            loop: while true {
                switch decoder.decode(&iterator) {
                case .scalarValue(let scalar): scalars.append(scalar)
                case .emptyInput: break loop
                case .error: throw error("Invalid UTF-8 in a string")
                }
            }
        }
        while true {
            guard at < bytes.count else { throw error("Unterminated string") }
            let byte = bytes[at]
            if byte == UInt8(ascii: "\"") {
                try flush(at)
                at += 1
                return String(scalars)
            } else if byte == UInt8(ascii: "\\") {
                try flush(at)
                at += 1
                scalars.append(try escaped())
                run = at
            } else if byte < 0x20 {
                throw error("Unescaped control character in a string")
            } else {
                at += 1
            }
        }
    }

    private mutating func escaped() throws(JSONParseError) -> Unicode.Scalar {
        guard at < bytes.count else { throw error("Unterminated string") }
        let byte = bytes[at]
        at += 1
        switch byte {
        case UInt8(ascii: "\""): return "\""
        case UInt8(ascii: "\\"): return "\\"
        case UInt8(ascii: "/"): return "/"
        case UInt8(ascii: "b"): return "\u{08}"
        case UInt8(ascii: "f"): return "\u{0C}"
        case UInt8(ascii: "n"): return "\n"
        case UInt8(ascii: "r"): return "\r"
        case UInt8(ascii: "t"): return "\t"
        case UInt8(ascii: "u"):
            let unit = try hex()
            if UTF16.isLeadSurrogate(unit), bytes.count - at >= 6, bytes[at] == UInt8(ascii: "\\"),
                bytes[at + 1] == UInt8(ascii: "u")
            {
                let resume = at
                at += 2
                let trail = try hex()
                if UTF16.isTrailSurrogate(trail) {
                    let value = 0x10000 + ((UInt32(unit) - 0xD800) << 10) + (UInt32(trail) - 0xDC00)
                    if let scalar = Unicode.Scalar(value) { return scalar }
                }
                at = resume
            }
            // A surrogate without its pair is no character: refused, as the Engine refuses it, rather than read as
            // U+FFFD, which would merge two strings that differ.
            guard let scalar = Unicode.Scalar(unit) else { throw error("Unpaired surrogate in a string") }
            return scalar
        default:
            at -= 1
            throw error("Invalid escape in a string")
        }
    }

    private mutating func hex() throws(JSONParseError) -> UInt16 {
        guard bytes.count - at >= 4 else { throw error("Invalid \\u escape in a string") }
        var value: UInt16 = 0
        for _ in 0..<4 {
            let byte = bytes[at]
            let digit: UInt8
            switch byte {
            case UInt8(ascii: "0")...UInt8(ascii: "9"): digit = byte - UInt8(ascii: "0")
            case UInt8(ascii: "a")...UInt8(ascii: "f"): digit = byte - UInt8(ascii: "a") + 10
            case UInt8(ascii: "A")...UInt8(ascii: "F"): digit = byte - UInt8(ascii: "A") + 10
            default: throw error("Invalid \\u escape in a string")
            }
            value = value << 4 | UInt16(digit)
            at += 1
        }
        return value
    }
}
