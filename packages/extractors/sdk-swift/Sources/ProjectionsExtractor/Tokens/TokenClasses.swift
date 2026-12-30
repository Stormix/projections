/// The character classes and cost tables the token estimator reads a text by.
enum TokenClasses {
    /// Thousandths of a token: the unit the weight tables write costs in.
    static let milliPerToken = 1000
    /// The first code point past ASCII, whose class the weight table's ranges say.
    static let firstNonASCII: UInt32 = 0x80

    /// No class: past the text's end.
    static let none = -1
    static let upper = 0
    static let lower = 1
    static let digit = 2
    static let space = 3
    static let blank = 4
    static let newline = 5
    static let punct = 6
    static let cjk = 7
    static let emoji = 8
    /// The first script's class: a script's class is this plus its index in the table's `scripts`.
    static let script = 9

    /// The tables every weight table has, before one per script, in this order.
    static let fixedTables = [
        "spaces", "newlines", "lower", "capitalized", "upper", "common", "prefix", "digits", "punct", "breaks", "cjk",
        "emoji",
    ]
    static let spacesTable = 0
    static let newlinesTable = 1
    static let lowerTable = 2
    static let capitalizedTable = 3
    static let upperTable = 4
    static let commonTable = 5
    static let prefixTable = 6
    static let digitsTable = 7
    static let punctTable = 8
    static let breaksTable = 9
    static let cjkTable = 10
    static let emojiTable = 11

    /// The classes a weight table's ranges name, besides its scripts.
    static let named = ["digit": digit, "blank": blank, "newline": newline, "punct": punct, "cjk": cjk, "emoji": emoji]

    static func ofScript(_ index: Int) -> Int { script + index }
    static func scriptOf(_ c: Int) -> Int { c >= script ? c - script : -1 }
    static func isLetter(_ c: Int) -> Bool { c == upper || c == lower || c >= script }
    static func isLower(_ c: Int) -> Bool { c == lower || c >= script }
    static func isWhitespace(_ c: Int) -> Bool { c == space || c == blank || c == newline }

    /// Whether whitespace of class `blank` joins the piece that follows, of class `next`.
    static func joins(_ blank: Int, _ next: Int) -> Bool {
        if blank == space {
            return isLetter(next) || next == punct || next == cjk || next == emoji
        } else if blank == self.blank {
            return isLetter(next)
        } else {
            return false
        }
    }

    /// The table a run of class `c` costs by.
    static func runTable(_ c: Int) -> Int {
        switch c {
        case digit: digitsTable
        case cjk: cjkTable
        case emoji: emojiTable
        default: punctTable
        }
    }

    /// The terms a word of `uppers` capitals then `lowers` lower-case letters costs.
    static func wordTerms(_ uppers: Int, _ lowers: Int) -> [TokenPieces.Term] {
        if uppers == 0 {
            return [.init(table: lowerTable, length: lowers)]
        } else if lowers == 0 {
            return [.init(table: upperTable, length: uppers)]
        } else if uppers == 1 {
            return [.init(table: capitalizedTable, length: 1 + lowers)]
        } else {
            return [.init(table: upperTable, length: uppers - 1), .init(table: capitalizedTable, length: 1 + lowers)]
        }
    }
}
