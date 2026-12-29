/// How many tokens a language model counts in a text, as the reference estimator (`projections-tokens`) estimates it,
/// with each estimator version's weight table, so an extraction's estimates are the same in every release and SDK.
public enum Tokens {
    /// The token estimator versions, oldest first.
    public static let estimators: [String] = TokenWeights.tables.map(\.version)

    /// Estimates how many tokens `family`'s models (the version's default family when nil) count in `text`, with the
    /// token estimator `estimator`.
    ///
    /// - Throws: ``ProtocolError`` when the version or the family is unknown.
    public static func estimate(_ text: String, estimator: String, family: String? = nil) throws -> TokenEstimate {
        let table = try TokenEstimator.named(estimator)
        let column = try table.family(family)
        let pieces = TokenPieces.split(text, table)
        let estimate = rounded(pieces, column, empty: text.isEmpty)
        let range =
            if let measured = column.range {
                scaled(estimate, measured)
            } else {
                try spanned(table, column, pieces, empty: text.isEmpty)
            }
        return TokenEstimate(
            estimate: estimate, low: range.low, high: range.high, estimator: table.version, family: column.name)
    }

    /// What a term of `length` costs, in thousandths of a token.
    private static func cost(_ costs: TokenEstimator.Costs, _ length: Int) -> Int {
        if length == 0 {
            return 0
        } else if length <= costs.lengths.count {
            return costs.lengths[length - 1]
        } else {
            return costs.lengths[costs.lengths.count - 1] + costs.beyond * (length - costs.lengths.count)
        }
    }

    private static func rounded(_ pieces: [TokenPieces.Piece], _ column: TokenEstimator.Family, empty: Bool) -> Int {
        guard !empty else { return 0 }
        var milli = 0
        for piece in pieces {
            for term in piece.terms {
                milli += cost(column.costs[term.table], term.length)
            }
        }
        return max(1, (milli + TokenClasses.milliPerToken / 2) / TokenClasses.milliPerToken)
    }

    private static func scaled(_ estimate: Int, _ range: TokenEstimator.Range) -> TokenEstimator.Range {
        let milli = TokenClasses.milliPerToken
        return TokenEstimator.Range(
            low: max(estimate * range.low / milli, min(estimate, 1)),
            high: (estimate * range.high + milli - 1) / milli
        )
    }

    private static func spanned(
        _ table: TokenEstimator, _ column: TokenEstimator.Family, _ pieces: [TokenPieces.Piece], empty: Bool
    ) throws -> TokenEstimator.Range {
        var low = Int.max
        var high = Int.min
        for name in column.spans ?? [] {
            let spanned = try table.family(name)
            guard let measured = spanned.range else {
                throw ProtocolError("token estimator \(table.version): \(name) has no range")
            }
            let range = scaled(rounded(pieces, spanned, empty: empty), measured)
            low = min(low, range.low)
            high = max(high, range.high)
        }
        guard low <= high else {
            throw ProtocolError("token estimator \(table.version): \(column.name) spans no family")
        }
        return TokenEstimator.Range(low: low, high: high)
    }
}

/// A token estimate: the most likely count, the range a family's models count within, and the estimator version and
/// family that made it.
public struct TokenEstimate: Hashable, Sendable, Codable {
    /// The most likely count.
    public let estimate: Int
    /// The fewest tokens the family's models count.
    public let low: Int
    /// The most tokens the family's models count.
    public let high: Int
    /// The estimator version.
    public let estimator: String
    /// The model family.
    public let family: String
}

extension Request {
    /// Estimates how many tokens a language model counts in `text`, with the estimator version and family the
    /// definition's `tokens` names (`family` in place of its family). The version is never implicit, so an
    /// extraction's estimates are the same in every release.
    ///
    /// - Throws: ``ProtocolError`` when the definition names no token estimator, or the version or family is unknown.
    public func estimateTokens(_ text: String, family: String? = nil) throws -> TokenEstimate {
        let settings = definition.object("tokens")
        guard let estimator = settings?.string("estimator"), !estimator.isEmpty else {
            throw ProtocolError(Words.say(Messages.tokensNeedEstimator, ["function": "estimateTokens"]))
        }
        return try Tokens.estimate(text, estimator: estimator, family: family ?? settings?.string("family"))
    }
}
