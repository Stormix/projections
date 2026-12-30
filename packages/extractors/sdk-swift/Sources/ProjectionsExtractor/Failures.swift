import Foundation

/// What a failure report's summary shares of an error the extractor doesn't throw with ``Extractor/fail(_:first:)``
/// (.decisions/0034-failure-summaries-are-the-sdks-words.md). Either way the whole error goes to stderr, the run's log
/// the summary points to.
public enum Summaries: Sendable {
    /// Only the SDK's words, the default: which stage failed, which tool and how, else the error's type. Throw
    /// ``Extractor/fail(_:first:)`` to share a reason.
    case sdk
    /// The error's message, then each underlying error's, outermost first, a tool's error still said only in the SDK's
    /// words. The messages are shared beyond the run's log (a pull request comment, a CI artifact): you are responsible
    /// for none of them holding a tool's output or a secret.
    case messages
}

/// Failures as the SDK reports them: an error's chain of underlying errors, its messages, the summary a failure report
/// says of it, and the whole error as the run's log shows it.
enum Failures {
    /// The marks besides white space that may separate a message's own words from its underlying error's message.
    private static let separators: Set<Character> = [":", ";", ",", "-"]

    /// `error`'s message: its `LocalizedError` description, a Foundation error's localized description, or its own
    /// description; nothing when it has none.
    static func message(of error: any Error) -> String {
        if let localized = (error as? any LocalizedError)?.errorDescription {
            return localized
        }
        if type(of: error) is NSError.Type {
            return (error as NSError).localizedDescription
        }
        // Every error converts to a description through Foundation's bridging: only its own type's is its message.
        if type(of: error) is any CustomStringConvertible.Type {
            return String(describing: error)
        }
        return ""
    }

    /// The error `error` wraps: a ``ChainedError``'s, a Foundation error's `NSUnderlyingErrorKey`, or a coding error's
    /// context's; nil when it wraps none.
    static func underlying(_ error: any Error) -> (any Error)? {
        if let chained = error as? any ChainedError {
            return chained.underlyingError
        }
        if let decoding = error as? DecodingError {
            switch decoding {
            case .typeMismatch(_, let context), .valueNotFound(_, let context), .keyNotFound(_, let context),
                .dataCorrupted(let context):
                return context.underlyingError
            @unknown default:
                return nil
            }
        }
        if let encoding = error as? EncodingError {
            switch encoding {
            case .invalidValue(_, let context): return context.underlyingError
            @unknown default: return nil
            }
        }
        if type(of: error) is NSError.Type {
            return (error as NSError).userInfo[NSUnderlyingErrorKey] as? any Error
        }
        return nil
    }

    /// `error` and the errors it wraps, outermost first, at most ``Limits/maxFailureCauses``.
    static func chain(_ error: any Error) -> [any Error] {
        var chain: [any Error] = [error]
        while chain.count < Limits.maxFailureCauses, let next = underlying(chain[chain.count - 1]) {
            chain.append(next)
        }
        return chain
    }

    /// The ``ExtractorFailure`` `error` is or wraps, if any.
    static func failure(in error: any Error) -> ExtractorFailure? {
        chain(error).lazy.compactMap { $0 as? ExtractorFailure }.first
    }

    /// A failure's summary for `error`, in the SDK's words alone: which stages failed (``StageError``), outermost
    /// first, then which tool and how (``ToolError``), else that the extractor failed, with the error's type. Never a
    /// message: one could repeat what a tool was given or wrote, or a secret. With ``Summaries/messages``, the messages
    /// instead, a tool still said in the SDK's words. Either way, a failed tool's purpose, the author's words, leads it.
    static func summary(of error: any Error, _ summaries: Summaries) -> String {
        let (summary, tool) = unpurposed(error, summaries)
        guard let purpose = tool?.purpose else { return summary }
        return bounded("\(purpose) failed: \(summary)")
    }

    private static func unpurposed(_ error: any Error, _ summaries: Summaries) -> (String, ToolError?) {
        let messages = summaries == .messages
        let links = chain(error)
        // A failed tool's whole message, which ends with what it wrote: no other message may share it.
        let toolMessage =
            messages ? (links.lazy.compactMap { $0 as? ToolError }.first.map { message(of: $0).trimmed } ?? "") : ""
        var stages: [String] = []
        var said: [String] = []
        var typeName: String?
        for (index, link) in links.enumerated() {
            if let tool = link as? ToolError {
                let words = (messages ? said : stages) + [tool.summary]
                return (bounded(words.joined(separator: ": ")), tool)
            } else if let stage = link as? StageError {
                let words = "The stage `\(stage.stage)` failed"
                if !stages.contains(words) {
                    stages.append(words)
                    said.append(words)
                }
            } else {
                typeName = typeName ?? self.typeName(of: link)
                // A message is read only when it may be shared.
                let next = index + 1 < links.count ? links[index + 1] : nil
                let own = messages ? without(ownWords(message(of: link).trimmed, next), toolMessage) : ""
                if !own.isEmpty, !said.contains(own) {
                    said.append(own)
                }
            }
        }
        if messages {
            let shared = said.joined(separator: ": ")
            return (shared.isEmpty ? Messages.extractorFailed : bounded(shared), nil)
        }
        let failed = stages.popLast() ?? Messages.extractorFailed
        stages.append(typeName.map { "\(failed) with \($0)" } ?? failed)
        return (bounded(stages.joined(separator: ": ")), nil)
    }

    /// The type `error` is (`MyExtractor.SchemaError`), as a summary may say it: a name, never text.
    static func typeName(of error: any Error) -> String? {
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._$")
        for name in [String(reflecting: type(of: error)), String(describing: type(of: error))] {
            if !name.isEmpty, name.count <= Limits.maxTypeCharacters, name.allSatisfy(allowed.contains) {
                return name
            }
        }
        return nil
    }

    /// `message` without `underlying`'s message when it ends with it whole, after nothing or a separator (white space,
    /// `:`, `;`, `,` or `-`): the chain says it next. What's left loses its trailing separators. Words that only end as
    /// the underlying error's message does are the author's own.
    static func ownWords(_ message: String, _ underlying: (any Error)?) -> String {
        let said = underlying.map { self.message(of: $0).trimmed } ?? ""
        guard !said.isEmpty, message.endsExactly(with: said) else { return message }
        let before = String(decoding: message.utf8.dropLast(said.utf8.count), as: UTF8.self)
        if let last = before.last, !separator(last) {
            return message
        }
        return String(before.reversed().drop(while: separator).reversed())
    }

    private static func separator(_ character: Character) -> Bool {
        character.isWhitespace || separators.contains(character)
    }

    /// `message` without `whole`, a failed tool's whole message: cut back to where it starts, at the message's start or
    /// after `": "` or `(`, wherever it does, then without trailing separators. A message that quotes only part of what
    /// the tool wrote is the author's own text.
    static func without(_ message: String, _ whole: String) -> String {
        guard !whole.isEmpty else { return message }
        var searched = message.startIndex
        while let found = message.range(of: whole, range: searched..<message.endIndex) {
            let before = String(message[..<found.lowerBound])
            if before.isEmpty || before.hasSuffix(": ") || before.hasSuffix("(") {
                return String(before.reversed().drop { separator($0) || $0 == "(" }.reversed())
            }
            searched = message.index(after: found.lowerBound)
        }
        return message
    }

    /// `text` when it has at most ``Limits/maxSummaryCharacters`` characters, else at most that many of them followed
    /// by an ellipsis. A cut inside a word keeps none of that word: a URL cut before its `@host` would keep credentials
    /// no redaction can recognize.
    static func bounded(_ text: String) -> String {
        let scalars = Array(text.unicodeScalars)
        guard scalars.count > Limits.maxSummaryCharacters else { return text }
        var end = Limits.maxSummaryCharacters
        while end > 0, !scalars[end].properties.isWhitespace {
            end -= 1
        }
        var kept = String.UnicodeScalarView(scalars[..<end])
        while let last = kept.last, last.properties.isWhitespace {
            kept.removeLast()
        }
        return String(kept) + "\u{2026}"
    }

    /// `error` as the run's log shows it: each error in its chain, with its type and message, outermost first.
    static func logged(_ error: any Error) -> String {
        chain(error).enumerated().map { index, link in
            let type = String(reflecting: Swift.type(of: link))
            let message = message(of: link)
            let line = message.isEmpty ? type : "\(type): \(message)"
            return index == 0 ? line : "caused by \(line)"
        }.joined(separator: "\n")
    }

    /// `message` as `error: ` and it, bounded to ``Contract/maxErrorBytes`` as the runner reads it: a word the cut falls
    /// inside is left out, since a URL cut before its `@host` would keep credentials the runner's redaction can't
    /// recognize.
    static func errorLine(_ message: String) -> String {
        let line = "error: " + message
        let bytes = Array(line.utf8)
        guard bytes.count > Contract.maxErrorBytes else { return line }
        var cut = Contract.maxErrorBytes
        while cut > 0, bytes[cut] & 0b1100_0000 == 0b1000_0000 {
            cut -= 1
        }
        let kept = String(decoding: bytes[..<cut], as: UTF8.self)
        let next = String(decoding: bytes[cut...].prefix(4), as: UTF8.self).first
        guard let next, !next.isWhitespace else { return kept.trimmedEnd }
        return String(kept.reversed().drop { !$0.isWhitespace }.reversed()).trimmedEnd
    }
}

extension String {
    /// The string without white space at either end.
    var trimmed: String {
        String(drop(while: \.isWhitespace).reversed().drop(while: \.isWhitespace).reversed())
    }

    /// The string without white space at its end.
    var trimmedEnd: String {
        String(reversed().drop(while: \.isWhitespace).reversed())
    }
}
