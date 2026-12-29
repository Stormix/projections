extension ScopeGlob {
    /// What a state tests a byte for.
    enum Test {
        case byte(UInt8)
        case separator
        case notSeparator
        case anything
        case held([Bool], negated: Bool)

        func passes(_ byte: UInt8) -> Bool {
            switch self {
            case .byte(let value): byte == value
            case .separator: byte == UInt8(ascii: "/")
            case .notSeparator: byte != UInt8(ascii: "/")
            case .anything: true
            case .held(let held, let negated): held[Int(byte)] != negated
            }
        }
    }

    /// A glob's tokens as a Thompson NFA over a path's bytes, run a state set at a time, so a match takes time linear in
    /// the path, whatever the glob: a backtracking expression could take exponential time on stars separated by literals
    /// (`*a*a*a…b`). A state is a byte test and the state after it, or, without a test, the states it moves to; state 0
    /// is past the glob's end.
    struct Automaton {
        private var states: [(test: Test?, following: [Int])] = [(nil, [])]

        private mutating func add(_ test: Test?, _ following: [Int]) -> Int {
            states.append((test, following))
            return states.count - 1
        }

        private mutating func byte(_ test: Test, _ following: Int) -> Int {
            add(test, [following])
        }

        private mutating func repeated(_ test: Test, _ following: Int) -> Int {
            let loop = add(nil, [])
            let body = byte(test, loop)
            states[loop] = (nil, [body, following])
            return loop
        }

        mutating func sequence(_ tokens: [Token], _ following: Int) -> Int {
            var next = following
            for token in tokens.reversed() {
                next = self.token(token, next)
            }
            return next
        }

        private mutating func token(_ token: Token, _ following: Int) -> Int {
            switch token {
            case .alternates(let branches, _):
                var starts: [Int] = []
                // A branch that writes nothing is left out, as globset leaves it out.
                for branch in branches where !branch.allSatisfy(\.isEmpty) {
                    starts.append(sequence(branch, following))
                }
                return starts.isEmpty ? following : add(nil, starts)
            case .literal(let scalar):
                var next = following
                for value in String(scalar).utf8.reversed() {
                    next = byte(.byte(value), next)
                }
                return next
            case .characterClass(let negated, let ranges):
                return byte(.held(Automaton.classBytes(ranges), negated: negated), following)
            case .any:
                return byte(.notSeparator, following)
            case .zeroOrMore:
                return repeated(.notSeparator, following)
            case .recursiveSuffix:
                return byte(.separator, repeated(.anything, following))
            case .recursivePrefix:
                let slash = byte(.separator, following)
                let across = repeated(.anything, byte(.separator, following))
                return add(nil, [slash, following, across])
            case .recursiveZeroOrMore:
                let slash = byte(.separator, following)
                let across = repeated(.anything, byte(.separator, following))
                return add(nil, [slash, byte(.separator, across)])
            }
        }

        /// The bytes a class holds, as globset writes it in a byte regular expression: each member's UTF-8 bytes, and a
        /// range from the last byte of its start to the first of its end, with the bytes around those as members.
        private static func classBytes(_ ranges: [(Unicode.Scalar, Unicode.Scalar)]) -> [Bool] {
            var held = [Bool](repeating: false, count: 256)
            for (start, end) in ranges {
                let first = Array(String(start).utf8)
                let last = Array(String(end).utf8)
                if start == end {
                    for value in first { held[Int(value)] = true }
                    continue
                }
                for value in first.dropLast() + last.dropFirst() { held[Int(value)] = true }
                if let low = first.last, let high = last.first, low <= high {
                    for value in low...high { held[Int(value)] = true }
                }
            }
            return held
        }

        private func closure(_ starts: [Int]) -> Set<Int> {
            var reached = Set<Int>()
            var pending = starts
            while let state = pending.popLast() {
                guard reached.insert(state).inserted else { continue }
                if states[state].test == nil {
                    pending.append(contentsOf: states[state].following)
                }
            }
            return reached
        }

        func matches(_ start: Int, _ bytes: [UInt8]) -> Bool {
            var current = closure([start])
            for value in bytes {
                var following: [Int] = []
                for state in current {
                    if let test = states[state].test, test.passes(value) {
                        following.append(contentsOf: states[state].following)
                    }
                }
                current = closure(following)
                if current.isEmpty {
                    return false
                }
            }
            return current.contains(0)
        }
    }
}
