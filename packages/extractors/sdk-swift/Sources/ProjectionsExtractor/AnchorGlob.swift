/// An anchor's glob in the shared grammar: `*` within a folder, `**` across folders (`**/` any folders, none
/// included), `?` one character, never a `/`; everything else itself. Matching runs every state at once, a character at
/// a time, so it takes time linear in the path, whatever the glob; a backtracking expression can take exponential time
/// on a path it doesn't match.
struct AnchorGlob {
    /// What a step of the glob does with a character.
    private enum Step {
        /// This one character.
        case literal(Unicode.Scalar)
        /// One character other than `/`.
        case one
        /// Any characters other than `/`, or none.
        case star
        /// Any characters, or none.
        case any
        /// Nothing: goes on to the next step, or past the `**/` it starts.
        case folders
    }

    /// The steps past a `folders` step that skipping its folders goes to: its any-characters and its slash.
    private static let foldersSkip = 3

    private let steps: [Step]

    /// `pattern`'s glob.
    init(_ pattern: String) {
        var steps: [Step] = []
        let scalars = Array(pattern.unicodeScalars)
        var index = 0
        func next(_ text: String) -> Bool {
            let wanted = Array(text.unicodeScalars)
            return scalars.count - index >= wanted.count && Array(scalars[index..<index + wanted.count]) == wanted
        }
        while index < scalars.count {
            let character = scalars[index]
            index += 1
            if character == "*", next("*/") {
                index += 2
                steps += [.folders, .any, .literal("/")]
            } else if character == "*", next("*") {
                index += 1
                steps.append(.any)
            } else if character == "*" {
                steps.append(.star)
            } else if character == "?" {
                steps.append(.one)
            } else {
                steps.append(.literal(character))
            }
        }
        self.steps = steps
    }

    /// Whether the glob matches the whole of `path`.
    func matches(_ path: String) -> Bool {
        var states = Set<Int>()
        enter(&states, 0)
        for character in path.unicodeScalars {
            if states.isEmpty {
                break
            }
            var next = Set<Int>()
            for state in states where state < steps.count {
                advance(&next, state, character)
            }
            states = next
        }
        return states.contains(steps.count)
    }

    /// Adds to `next` where step `state` goes over `character`, if it takes it.
    private func advance(_ next: inout Set<Int>, _ state: Int, _ character: Unicode.Scalar) {
        let folder = character != "/"
        switch steps[state] {
        case .literal(let wanted) where wanted == character: enter(&next, state + 1)
        case .one where folder: enter(&next, state + 1)
        case .star where folder: enter(&next, state)
        case .any: enter(&next, state)
        default: break
        }
    }

    /// Adds `state` to `states`, with every state it goes on to without taking a character: from a worklist, not by
    /// recursion, so a glob of many `**` in a row can't exhaust the stack.
    private func enter(_ states: inout Set<Int>, _ state: Int) {
        var pending = [state]
        while let state = pending.popLast() {
            guard states.insert(state).inserted, state < steps.count else { continue }
            switch steps[state] {
            case .folders:
                pending += [state + AnchorGlob.foldersSkip, state + 1]
            case .star, .any:
                pending.append(state + 1)
            default:
                break
            }
        }
    }
}
