import Foundation

// Tools a request runs in the runner's supervision, after checking trust.
extension Request {
    /// The most a tool may write to stdout: what the extractor itself may write, the definition's
    /// `execution.maxOutputBytes` (``Contract/defaultStdout`` unless it says otherwise, never more than
    /// ``Contract/maxStdout``).
    public var maxToolOutput: Int {
        ToolEnvironment.maxOutput(definition)
    }

    /// The names of the environment variables the definition grants its tools (`execution.environment`).
    ///
    /// - Throws: ``ProtocolError`` when `execution.environment` isn't an array of strings.
    public var grantedVariables: [String] {
        get throws { try ToolEnvironment.granted(definition) }
    }

    /// Fails unless the run is trusted (`--trust`): call it immediately before running ecosystem tools or repository
    /// code. ``run(_:requireTrust:)`` calls it unless told the tool needs no trust.
    ///
    /// - Throws: ``ProtocolError`` when the run isn't trusted.
    public func requireTrust() throws {
        guard trusted else {
            throw ProtocolError(
                "\(definition.string("id") ?? "Extractor") executes ecosystem tools or repository code; review it and pass --trust."
            )
        }
    }

    /// The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`, the temporary
    /// directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and user
    /// folder stand-ins) plus each of `names` this process has, all with this process's values.
    public func toolEnvironment(_ names: [String]) -> [String: String] {
        ToolEnvironment.of(names)
    }

    /// Runs `command` in the runner's supervision, after checking trust unless `requireTrust` is false (for a tool that
    /// runs no repository code): in the project's directory unless it names another, with ``toolEnvironment(_:)`` of
    /// the ``grantedVariables`` and its own variables over them, and stdout bounded by ``maxToolOutput``.
    ///
    /// - Returns: Its stdout, and the end of its stderr.
    /// - Throws: ``ProtocolError`` when the run isn't trusted or the definition's grants are malformed, and
    ///   ``ToolError`` when the tool didn't start, failed, wrote more than it may, or wrote stdout that isn't UTF-8.
    public func run(_ command: ToolCommand, requireTrust: Bool = true) throws -> ToolOutput {
        if requireTrust {
            try self.requireTrust()
        }
        var environment = toolEnvironment(try grantedVariables)
        for (name, value) in command.environment {
            // Windows reads names in any case, so the command's own replaces an inherited `PATH` it names `Path`.
            if ToolPath.windows {
                for inherited in environment.keys where inherited.lowercased() == name.lowercased() {
                    environment[inherited] = nil
                }
            }
            environment[name] = value
        }
        let extraction = maxToolOutput
        // The command's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        let capped = command.maxStandardOutput.map { $0 < extraction } ?? false
        do {
            return try ToolRunner.run(
                command.tool,
                command.arguments,
                directory: try command.workingDirectory ?? root,
                input: command.standardInput,
                environment: environment,
                limit: capped ? command.maxStandardOutput ?? extraction : extraction,
                extractionLimit: capped ? extraction : nil
            )
        } catch var error as ToolError {
            error.purpose = command.purposeLine
            throw error
        }
    }

    /// Runs `tool` with `arguments` as ``run(_:requireTrust:)`` does, after checking trust.
    @discardableResult
    public func run(_ tool: String, _ arguments: String...) throws -> ToolOutput {
        try run(ToolCommand(tool, arguments))
    }
}
