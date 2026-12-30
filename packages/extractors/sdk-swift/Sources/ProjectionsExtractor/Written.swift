/// A declaration's written form (`api/v0`'s `data.written`), built a fragment at a time, so ``signature`` and
/// ``fragments`` come from the same calls and always agree: its text as its language writes it, as ordered fragments
/// that join to exactly `data.signature`.
public struct Written: Hashable, Sendable {
    /// The fragments so far, in order: `data.written`.
    public private(set) var fragments: [API.WrittenFragment] = []

    /// An empty written form.
    public init() {}

    /// Appends `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind` (such as
    /// `keyword`, `name` or `type`). Empty text appends nothing.
    public mutating func push(_ text: String, of: String? = nil, kind: String? = nil) {
        if !text.isEmpty {
            fragments.append(API.WrittenFragment(text: text, of: of, kind: kind))
        }
    }

    /// This written form with `text` appended, as ``push(_:of:kind:)`` appends it, to build one in a chain.
    public func pushing(_ text: String, of: String? = nil, kind: String? = nil) -> Written {
        var written = self
        written.push(text, of: of, kind: kind)
        return written
    }

    /// The declaration's text: the fragments' texts joined, `data.signature`.
    public var signature: String {
        Written.text(fragments)
    }

    /// A written form's text: only the fragments that belong to the structure whose JSON Pointer is `of` (whose `of` is
    /// that pointer or one inside it, segment by segment), or every fragment's when `of` is nil.
    public static func text(_ fragments: [API.WrittenFragment], of structure: String? = nil) -> String {
        fragments.filter { fragment in structure.map { belongs(fragment.of, to: $0) } ?? true }.map(\.text).joined()
    }

    private static func belongs(_ of: String?, to structure: String) -> Bool {
        guard let of, of.startsExactly(with: structure) else { return false }
        return of.utf8.count == structure.utf8.count || of.dropping(prefix: structure).startsExactly(with: "/")
    }
}
