import ProjectionsExtractor

// The pointers a volatile declaration writes, as the extraction schema shapes them, as ``WellFormed`` checks them.
extension WellFormed {
    /// The longest pointer, in UTF-8 bytes: the Engine's limit, stricter than the schema's 1,024 code points, so the
    /// harness refuses what the Engine refuses.
    static let maxPointerBytes = 1024

    /// Whether `value` is a pointer under `/data/` of at most ``maxPointerBytes``, each `~` escaping `0` or `1`.
    static func pointer(_ value: JSONValue?) -> Bool {
        guard let pointer = value?.stringValue, pointer.utf8.count <= maxPointerBytes,
            pointer.utf8.starts(with: "/data/".utf8)
        else {
            return false
        }
        var bytes = pointer.utf8.makeIterator()
        while let byte = bytes.next() {
            guard byte == UInt8(ascii: "~") else { continue }
            guard let next = bytes.next(), next == UInt8(ascii: "0") || next == UInt8(ascii: "1") else { return false }
        }
        return true
    }
}
