import Foundation
import ProjectionsExtractor

/// A failures case: an extractor run as ``Extractor/run(request:summaries:_:)`` runs one, on the case's request, that
/// warns and then fails as the case says, or throws its error, each message's the one around the next's. Its answer is
/// the failure report it wrote on stdout, its exit status and what it wrote to stderr.
func failures(_ testCase: JSONObject) throws -> JSONValue {
    let summaries: Summaries = testCase.string("summaries") == "messages" ? .messages : .sdk
    let run = Extractor.run(request: Data((testCase["stdin"] ?? .null).json.utf8), summaries: summaries) { request in
        try warnings(request, testCase)
        if let fail = testCase.array("fail") {
            throw try failure(fail)
        }
        if let tools = testCase.array("tools") {
            throw try wrapped(request, testCase, tools.compactMap(\.objectValue))
        }
        var raised: (any Error)?
        for text in (testCase.array("raise") ?? []).reversed() {
            raised = DriverError(text.stringValue ?? "", wrapping: raised)
        }
        throw raised ?? DriverError("")
    }
    return [
        "exit": .number(JSONNumber(Int(run.status))),
        "report": try JSONValue.parse(run.standardOutput),
        "stderr": .string(run.standardError),
    ]
}

/// The error a failures case's tool ends with, run as an extractor runs one, for its purpose.
func toolError(_ request: Request, _ tool: JSONObject) throws -> ToolError {
    // Swift runs no command line itself, nor an argument list through a shell: sh -c runs one.
    let argv = tool.array("command")?.compactMap(\.stringValue) ?? ["sh", "-c", tool.string("shell") ?? ""]
    var command = ToolCommand(argv[0], Array(argv.dropFirst()), purpose: tool.string("purpose"))
    command.maxStandardOutput = tool["maxStdout"]?.numberValue?.intValue
    do {
        _ = try request.run(command)
    } catch let failed as ToolError {
        return failed
    }
    throw DriverError("the tool \(JSONValue.object(tool).json) succeeded")
}

/// A failures case's tools' error, through each of its `wrap` in turn.
func wrapped(_ request: Request, _ testCase: JSONObject, _ tools: [JSONObject]) throws -> any Error {
    let errors = try tools.map { try toolError(request, $0) }
    var error: any Error = errors[0]
    for wrap in (testCase.array("wrap") ?? []).compactMap(\.objectValue) {
        if wrap.contains("aggregate") {
            throw DriverError("Swift has no error that holds several, which gaps.json declares")
        } else if let stage = wrap.string("stage") {
            let raised = error
            var context: Void = ()
            do {
                try Pipeline([Stage<Void>(stage) { _ in throw raised }]).run(&context)
            } catch let failed {
                error = failed
            }
        } else if let words = wrap.string("cause") {
            error = DriverError(words, wrapping: error)
        } else if let words = wrap.string("dashed") {
            error = DriverError("\(words) - \(message(error))", wrapping: error)
        } else if wrap.contains("same") {
            error = DriverError(message(error), wrapping: error)
        } else if let words = wrap.string("repeat") {
            error = DriverError("\(words): \(message(error))", wrapping: error)
        } else if let words = wrap.string("quote") {
            let wrote = String(decoding: errors[0].standardError, as: UTF8.self)
            error = DriverError("\(words): \(wrote.prefix(quotedCharacters))", wrapping: error)
        } else {
            error = DriverError("\(wrap.string("embed") ?? "") (\(message(error)))", wrapping: error)
        }
    }
    return error
}
