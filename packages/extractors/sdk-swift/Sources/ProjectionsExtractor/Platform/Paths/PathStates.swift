import Foundation

/// What reading a path's attributes found when it found nothing: missing, or a link.
extension RepositoryPaths {
    /// Whether `error`, from reading a path's attributes, says nothing is there: no such file, or a parent that's missing.
    static func isMissing(_ error: any Error) -> Bool {
        let error = error as NSError
        if error.domain == NSCocoaErrorDomain, error.code == NSFileReadNoSuchFileError {
            return true
        }
        let underlying = (error.userInfo[NSUnderlyingErrorKey] as? NSError) ?? error
        return underlying.domain == NSPOSIXErrorDomain
            && (underlying.code == Int(ENOENT) || underlying.code == Int(ENOTDIR))
    }

    /// Whether `path` is a symbolic link, dangling or not.
    static func isLink(_ path: String) -> Bool {
        (try? FileManager.default.destinationOfSymbolicLink(atPath: path)) != nil
    }
}
