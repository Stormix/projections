extension ScopeGlob {
    /// A glob the runner's matcher doesn't compile, which then matches nothing.
    struct Unparsed: Error {}

    /// `glob`'s tokens, as globset parses them.
    struct Parser {
        private let characters: [Unicode.Scalar]
        private var index = 0
        private var previous: Unicode.Scalar?
        private var current: Unicode.Scalar?
        private var branches: [[Token]] = [[]]
        private var alternates: [Int] = []

        init(_ glob: String) {
            characters = Array(glob.unicodeScalars)
        }

        @discardableResult
        private mutating func bump() -> Unicode.Scalar? {
            previous = current
            current = index < characters.count ? characters[index] : nil
            index += 1
            return current
        }

        private func peek() -> Unicode.Scalar? {
            index < characters.count ? characters[index] : nil
        }

        private mutating func push(_ token: Token) {
            branches[branches.count - 1].append(token)
        }

        private mutating func pair() {
            push(.zeroOrMore)
            push(.zeroOrMore)
        }

        private mutating func star() {
            let before = previous
            guard peek() == "*" else {
                push(.zeroOrMore)
                return
            }
            bump()
            if branches[branches.count - 1].isEmpty {
                if let next = peek(), next != "/" {
                    pair()
                } else {
                    push(.recursivePrefix)
                    bump()
                }
                return
            }
            if before != "/", branches.count <= 1 || (before != "," && before != "{") {
                pair()
                return
            }
            let suffix: Bool
            switch peek() {
            case nil:
                bump()
                suffix = true
            case let next? where (next == "," || next == "}") && branches.count >= 2:
                suffix = true
            case "/"?:
                bump()
                suffix = false
            default:
                pair()
                return
            }
            let popped = branches[branches.count - 1].removeLast()
            switch popped {
            case .recursivePrefix, .recursiveSuffix: push(popped)
            default: push(suffix ? .recursiveSuffix : .recursiveZeroOrMore)
            }
        }

        private mutating func characterClass() throws(Unparsed) {
            var ranges: [(Unicode.Scalar, Unicode.Scalar)] = []
            var negated = false
            if peek() == "!" || peek() == "^" {
                bump()
                negated = true
            }
            var first = true
            var inRange = false
            while true {
                guard let character = bump() else { throw Unparsed() }
                if character == "]" {
                    if !first {
                        break
                    }
                    ranges.append((character, character))
                } else if character == "-" {
                    if first {
                        ranges.append(("-", "-"))
                    } else if inRange {
                        try Parser.extend(&ranges[ranges.count - 1], "-")
                        inRange = false
                    } else {
                        inRange = true
                    }
                } else {
                    if inRange {
                        try Parser.extend(&ranges[ranges.count - 1], character)
                    } else {
                        ranges.append((character, character))
                    }
                    inRange = false
                }
                first = false
            }
            if inRange {
                ranges.append(("-", "-"))
            }
            push(.characterClass(negated: negated, ranges: ranges))
        }

        private static func extend(_ span: inout (Unicode.Scalar, Unicode.Scalar), _ end: Unicode.Scalar)
            throws(Unparsed)
        {
            span.1 = end
            if end.value < span.0.value {
                throw Unparsed()
            }
        }

        mutating func parse() throws(Unparsed) -> [Token] {
            var character = bump()
            while let read = character {
                switch read {
                case "?":
                    push(.any)
                case "*":
                    star()
                case "[":
                    try characterClass()
                case "{":
                    alternates.append(branches.count)
                    branches.append([])
                case "}":
                    guard let start = alternates.popLast() else { throw Unparsed() }
                    let held = Array(branches[start...])
                    branches.removeSubrange(start...)
                    // Computed once, as each group closes: a group that writes nothing keeps nothing, so
                    // alternatives nested however deeply never build a deep tree.
                    let inner = held.lazy.flatMap { $0 }.map(\.depth).max() ?? 0
                    let writes = held.contains { branch in !branch.allSatisfy(\.isEmpty) }
                    guard !writes || inner < ScopeGlob.maxAlternatesDepth else { throw Unparsed() }
                    push(writes ? .alternates(held, depth: inner + 1) : .alternates([], depth: 0))
                case "," where !alternates.isEmpty:
                    branches.append([])
                case "\\":
                    guard let escaped = bump() else { throw Unparsed() }
                    push(.literal(escaped))
                default:
                    push(.literal(read))
                }
                character = bump()
            }
            guard branches.count == 1 else { throw Unparsed() }
            return branches[0]
        }
    }
}
