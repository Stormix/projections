import Foundation

/// The environment a tool ``Request/run(_:requireTrust:)`` runs with: the base one, and the variables the
/// definition grants.
enum ToolEnvironment {
    /// The variables every tool's base environment copies from this process when it has them: the search path, the
    /// Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner gives
    /// every extractor, and on Windows the machine's locations and settings and the stand-ins for the user's data
    /// folders it gives one unless the definition grants the real ones; and, offline, the ecosystems' offline variables
    /// the runner sets.
    static let baseVariables = [
        "PATH", "SystemRoot", "TMPDIR", "TMP", "TEMP", "GOCACHE", "GOMODCACHE", "CARGO_TARGET_DIR",
        "PROJECTIONS_TOOLCHAIN_CACHES", "SystemDrive", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432",
        "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "ProgramData", "ALLUSERSPROFILE",
        "PROCESSOR_ARCHITECTURE", "PROCESSOR_ARCHITEW6432", "PATHEXT", "ComSpec", "NUMBER_OF_PROCESSORS", "OS",
        "APPDATA",
        "LOCALAPPDATA",
        // Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can.
        "CARGO_NET_OFFLINE", "GOPROXY", "GONOPROXY", "npm_config_offline", "YARN_ENABLE_OFFLINE_MODE", "PIP_NO_INDEX",
        "UV_OFFLINE", "COMPOSER_DISABLE_NETWORK", "MAVEN_ARGS", "GIT_NO_LAZY_FETCH",
    ]

    /// The base environment (a UTF-8 locale, UTC, and each of ``baseVariables`` this process has) plus each of `names`
    /// this process has, all with this process's values, its names in any case on Windows.
    static func of(_ names: [String]) -> [String: String] {
        let own = ProcessInfo.processInfo.environment
        var environment = ["LANG": "C.UTF-8", "LC_ALL": "C.UTF-8", "TZ": "UTC"]
        for name in baseVariables + names {
            if let value = ToolPath.variable(own, name) {
                environment[ToolPath.windows ? own.keys.first { $0.lowercased() == name.lowercased() } ?? name : name] =
                    value
            }
        }
        return environment
    }

    /// The most a tool may write to stdout: the definition's `execution.maxOutputBytes`, bounded.
    static func maxOutput(_ definition: JSONObject) -> Int {
        if let bytes = definition.object("execution")?["maxOutputBytes"]?.numberValue?.intValue, bytes >= 0 {
            return max(1, min(bytes, Contract.maxStdout))
        }
        return Contract.defaultStdout
    }

    /// The names of the variables the definition grants its tools (`execution.environment`).
    static func granted(_ definition: JSONObject) throws -> [String] {
        guard let granted = definition.object("execution")?["environment"] else { return [] }
        guard let names = granted.arrayValue?.compactMap(\.stringValue), names.count == granted.arrayValue?.count else {
            throw ProtocolError("The definition's execution.environment must be an array of variable names")
        }
        return names
    }
}

/// Finding a tool named without a path as the tool's own environment would, as the other SDKs do: on its `PATH` (with
/// its `PATHEXT` on Windows), never this process's.
enum ToolPath {
    /// What Windows tries after a name without an extension when `PATHEXT` doesn't say.
    private static let windowsExtensions = ".COM;.EXE;.BAT;.CMD"

    /// Whether this process runs on Windows.
    static var windows: Bool {
        #if os(Windows)
            true
        #else
            false
        #endif
    }

    /// The program `tool` names: `tool` itself when it has a path, a relative one relative to `directory`, where the
    /// tool runs (`./gradlew` is the project's), as a POSIX shell started there finds it; else the first program of that
    /// name in a directory on `environment`'s `PATH`, or nil when there's none or no `PATH`. A relative `PATH` entry is
    /// relative to `directory` too.
    static func resolved(_ tool: String, environment: [String: String], directory: String) -> String? {
        let base = URL(fileURLWithPath: directory, isDirectory: true)
        // By scalar: a combining mark after a separator makes one character of them to Swift, but not to the system.
        let scalars = tool.unicodeScalars
        if scalars.contains("/") || (windows && scalars.contains("\\")) {
            return URL(fileURLWithPath: tool, relativeTo: base).standardizedFileURL.path
        }
        guard let path = variable(environment, "PATH") else { return nil }
        for entry in path.split(separator: windows ? ";" : ":", omittingEmptySubsequences: true) {
            for candidate in candidates(String(entry), tool, environment) {
                let file = URL(fileURLWithPath: candidate, relativeTo: base).standardizedFileURL.path
                var directory: ObjCBool = false
                if FileManager.default.fileExists(atPath: file, isDirectory: &directory), !directory.boolValue,
                    windows || FileManager.default.isExecutableFile(atPath: file)
                {
                    return file
                }
            }
        }
        return nil
    }

    /// `environment`'s variable `name`, in any case on Windows, as Windows reads names.
    static func variable(_ environment: [String: String], _ name: String) -> String? {
        if let value = environment[name] {
            return value
        }
        guard windows else { return nil }
        return environment.first { $0.key.lowercased() == name.lowercased() }?.value
    }

    /// The files `tool` in `directory` may be: on Windows, without an extension, it with each of PATHEXT's.
    private static func candidates(_ directory: String, _ tool: String, _ environment: [String: String]) -> [String] {
        let path = directory + (windows ? "\\" : "/") + tool
        guard windows, !tool.contains(".") else { return [path] }
        let given = variable(environment, "PATHEXT") ?? ""
        let extensions = given.isEmpty ? windowsExtensions : given
        return extensions.split(separator: ";").map { path + $0 }
    }
}
