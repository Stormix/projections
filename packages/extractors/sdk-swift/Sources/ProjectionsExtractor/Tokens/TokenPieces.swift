/// A text split into the pieces the token estimator costs, as the reference splits it.
struct TokenPieces {
    /// A run of characters costed by one table.
    struct Term: Hashable {
        let table: Int
        let length: Int
    }

    /// A piece of the text and the terms it costs.
    struct Piece {
        let text: String
        let terms: [Term]
    }

    private let scalars: [Unicode.Scalar]
    private let common: Set<ExactString>
    private let classes: [Int]
    private var pieces: [Piece] = []

    private init(_ text: String, _ table: TokenEstimator) {
        scalars = Array(text.unicodeScalars)
        common = table.common
        classes = scalars.map { table.classOf($0.value) }
    }

    static func split(_ text: String, _ table: TokenEstimator) -> [Piece] {
        var splitter = TokenPieces(text, table)
        var index = 0
        while index < splitter.classes.count {
            index = splitter.next(index)
        }
        return splitter.pieces
    }

    private mutating func next(_ index: Int) -> Int {
        let c = classes[index]
        if TokenClasses.isWhitespace(c) {
            return whitespace(index)
        } else if TokenClasses.isLetter(c) {
            return word(index, index, prefixed: false)
        } else if c == TokenClasses.punct, TokenClasses.isLetter(at(index + 1)) {
            return word(index, index + 1, prefixed: true)
        } else {
            return runPiece(index, index)
        }
    }

    private func at(_ index: Int) -> Int {
        index < classes.count ? classes[index] : TokenClasses.none
    }

    private func run(_ start: Int, _ belongs: (Int) -> Bool) -> Int {
        var end = start
        while end < classes.count, belongs(classes[end]) {
            end += 1
        }
        return end
    }

    private func text(_ start: Int, _ end: Int) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: scalars[start..<end])
        return String(view)
    }

    private mutating func emit(_ start: Int, _ end: Int, _ terms: [Term]) {
        pieces.append(Piece(text: text(start, end), terms: terms.filter { $0.length > 0 }))
    }

    private mutating func runPiece(_ from: Int, _ start: Int) -> Int {
        let c = classes[start]
        let end = run(start) { $0 == c }
        let breaksEnd = c == TokenClasses.punct ? run(end) { $0 == TokenClasses.newline } : end
        emit(
            from, breaksEnd,
            [
                Term(table: TokenClasses.runTable(c), length: end - start),
                Term(table: TokenClasses.breaksTable, length: breaksEnd - end),
            ])
        return breaksEnd
    }

    private mutating func word(_ from: Int, _ start: Int, prefixed: Bool) -> Int {
        let uppersEnd = run(start) { $0 == TokenClasses.upper }
        let end = TokenClasses.isLower(at(uppersEnd)) ? run(uppersEnd, TokenClasses.isLower) : uppersEnd
        var terms: [Term] = prefixed ? [Term(table: TokenClasses.prefixTable, length: 1)] : []
        // The script the table's `scripts` lists last among the word's letters.
        let script = (start..<end).map { TokenClasses.scriptOf(classes[$0]) }.max() ?? -1
        if common.contains(ExactString(text(start, end))) {
            terms.append(Term(table: TokenClasses.commonTable, length: 1))
        } else if script >= 0 {
            terms.append(Term(table: TokenClasses.fixedTables.count + script, length: end - start))
        } else {
            terms += TokenClasses.wordTerms(uppersEnd - start, end - uppersEnd)
        }
        emit(from, end, terms)
        return end
    }

    private mutating func whitespace(_ start: Int) -> Int {
        let end = run(start, TokenClasses.isWhitespace)
        var lastBreak = end - 1
        while lastBreak >= start, classes[lastBreak] != TokenClasses.newline {
            lastBreak -= 1
        }
        if lastBreak >= start {
            emit(start, lastBreak + 1, [Term(table: TokenClasses.newlinesTable, length: lastBreak + 1 - start)])
            return lastBreak + 1
        }
        let last = end - 1
        let blank = classes[last]
        let next = at(end)
        if next == TokenClasses.none || !TokenClasses.joins(blank, next) {
            emit(start, end, [Term(table: TokenClasses.spacesTable, length: end - start)])
            return end
        }
        if last > start {
            emit(start, last, [Term(table: TokenClasses.spacesTable, length: last - start)])
        }
        if TokenClasses.isLetter(next) {
            return word(last, end, prefixed: blank == TokenClasses.blank)
        } else {
            return runPiece(last, end)
        }
    }
}
