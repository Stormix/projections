import ProjectionsExtractor

// The extraction's values as the Engine reads them, as ``WellFormed`` checks them.
extension WellFormed {
    /// The deepest an extraction's JSON nests, counted from the document as depth zero.
    static let maxDepth = 50

    /// Fails unless every number in `document` is finite and within JavaScript's safe integers, and its JSON nests no
    /// deeper than ``maxDepth``: the Engine refuses either. Walked from a worklist, not by recursion.
    static func values(_ document: JSONObject) throws {
        var pending: [(value: JSONValue, at: String, depth: Int)] = [(.object(document), "", 0)]
        while let (value, at, depth) = pending.popLast() {
            guard depth <= maxDepth else {
                throw PreservationError("Extraction JSON nesting exceeds \(maxDepth) levels")
            }
            switch value {
            case .number(let number):
                guard number.doubleValue.isFinite, abs(number.doubleValue) <= Double(maxSafe) else {
                    throw malformed("\(at) is a number beyond ±\(maxSafe)")
                }
            case .array(let items):
                pending += items.enumerated().map { ($0.element, "\(at)/\($0.offset)", depth + 1) }
            case .object(let object):
                pending += object.keys.compactMap { key in object[key].map { ($0, "\(at)/\(key)", depth + 1) } }
            default:
                break
            }
        }
    }
}
