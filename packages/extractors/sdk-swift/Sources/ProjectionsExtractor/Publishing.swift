import Foundation

/// Publishing the extractor's one document, the extraction or a failure report
/// (.decisions/0070-extractor-result-file.md): to the file the request names in `result`, written beside it and renamed
/// to it once, so nothing else the process prints can mix with it; else to stdout, as the runner reads it from an
/// extractor that doesn't publish one.
enum Publishing {
    /// The request's `result`, when it names a file the SDK can publish to; else nil.
    static func target(_ request: JSONObject?) -> (file: String, maxBytes: Int)? {
        guard let result = request?.object("result"), let file = result.string("file"),
            let maxBytes = result["maxBytes"]?.numberValue?.intValue, maxBytes >= 1,
            (file as NSString).isAbsolutePath
        else {
            return nil
        }
        return (file, maxBytes)
    }

    /// Publishes `document`, whole: to `target`'s file, written to `<file>.tmp` (which must not exist), closed, then
    /// renamed to it; else to `standardOutput`.
    static func publish(_ document: Data, to target: (file: String, maxBytes: Int)?, standardOutput: (Data) -> Void)
        throws
    {
        guard let target else {
            standardOutput(document)
            return
        }
        let temporary = target.file + ".tmp"
        try document.write(to: URL(fileURLWithPath: temporary), options: .withoutOverwriting)
        #if !os(Windows)
            // Readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner,
            // whose user a container engine may map the extractor's away from (rootless Podman's does).
            try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: temporary)
        #endif
        try FileManager.default.moveItem(atPath: temporary, toPath: target.file)
    }
}
