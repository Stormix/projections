extension ScopeGlob {
    /// A glob's token, as globset parses it.
    indirect enum Token {
        case literal(Unicode.Scalar)
        case characterClass(negated: Bool, ranges: [(Unicode.Scalar, Unicode.Scalar)])
        case any
        case zeroOrMore
        case recursivePrefix
        case recursiveSuffix
        case recursiveZeroOrMore
        /// Alternatives, and how deeply alternatives that write something nest in them: 0 for one that writes
        /// nothing, which globset leaves out, and which keeps no branches.
        case alternates([[Token]], depth: Int)

        /// How deeply alternatives that write something nest in this token.
        var depth: Int {
            if case .alternates(_, let depth) = self { depth } else { 0 }
        }

        /// Whether it writes nothing: alternatives, each of whose branches does too.
        var isEmpty: Bool {
            if case .alternates(_, 0) = self { true } else { false }
        }
    }

    /// The deepest alternatives that write something may nest: the runner's matcher writes each as two nested groups
    /// of a regular expression, whose parser takes 250 at most, so it compiles none deeper (it fails on 125).
    static let maxAlternatesDepth = 124
}
