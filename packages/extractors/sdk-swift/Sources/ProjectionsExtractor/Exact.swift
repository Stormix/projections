// Strings compared as the protocol compares them, by their code units. Swift's own `==`, `hasPrefix` and hashing
// treat canonically equivalent strings as equal (a precomposed `é` and `e` with a combining accent), which would merge
// two paths or IDs the Engine, Git and the file system keep apart.

extension String {
    /// Whether this string is `other`, code unit for code unit.
    func isExactly(_ other: String) -> Bool {
        utf8.elementsEqual(other.utf8)
    }

    /// Whether this string starts with `prefix`, code unit for code unit.
    func startsExactly(with prefix: String) -> Bool {
        utf8.starts(with: prefix.utf8)
    }

    /// Whether this string ends with `suffix`, code unit for code unit.
    func endsExactly(with suffix: String) -> Bool {
        utf8.count >= suffix.utf8.count && utf8.reversed().starts(with: suffix.utf8.reversed())
    }

    /// This string's parts between the scalars `isSeparator` matches, empty ones kept. A `/` followed by a combining
    /// mark separates two parts here, as file systems read paths, though Swift reads the two as one character.
    func exactSplit(where isSeparator: (Unicode.Scalar) -> Bool) -> [String] {
        unicodeScalars.split(omittingEmptySubsequences: false, whereSeparator: isSeparator).map {
            String(String.UnicodeScalarView($0))
        }
    }

    /// This string after its first `count` UTF-8 bytes, which end a prefix it starts with exactly.
    func dropping(prefix: String) -> String {
        String(decoding: utf8.dropFirst(prefix.utf8.count), as: UTF8.self)
    }
}

/// A string hashed and compared by its code units, as a key the protocol tells apart from every other.
struct ExactString: Hashable, Sendable {
    let value: String

    init(_ value: String) {
        self.value = value
    }

    static func == (left: ExactString, right: ExactString) -> Bool {
        left.value.isExactly(right.value)
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(value.utf8.count)
        for byte in value.utf8 {
            hasher.combine(byte)
        }
    }
}

/// The orders the protocol sorts in.
enum Order {
    /// Whether `left` comes before `right` in UTF-8 byte order, Unicode's code point order: the revision's files'.
    static func bytes(_ left: String, _ right: String) -> Bool {
        left.utf8.lexicographicallyPrecedes(right.utf8)
    }

    /// Whether `left` comes before `right` in UTF-16 code unit order, JavaScript's and the Engine's: item IDs'.
    static func utf16(_ left: String, _ right: String) -> Bool {
        left.utf16.lexicographicallyPrecedes(right.utf16)
    }
}
