import Foundation
import ProjectionsExtractor

/// A result case, run as an extractor runs: its exit status and what it wrote to stdout. The runner reads its result.
func result(_ testCase: JSONObject) throws -> JSONValue {
    let process = Process()
    process.executableURL = Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])
    process.arguments = [resultArgument]
    var environment = ProcessInfo.processInfo.environment
    environment[caseVariable] = JSONValue.object(testCase).json
    process.environment = environment
    let input = Pipe()
    let output = Pipe()
    process.standardInput = input
    process.standardOutput = output
    try process.run()
    try input.fileHandleForWriting.write(contentsOf: Data((testCase["stdin"] ?? .null).json.utf8))
    try input.fileHandleForWriting.close()
    let stdout = output.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    return [
        "exit": .number(JSONNumber(Int(process.terminationStatus))),
        "stdout": .string(String(decoding: stdout, as: UTF8.self)),
    ]
}

/// Prints `line` to stdout, at once.
func printed(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

/// A result case's extractor, run as this process: it reads the request, prints around publishing its extraction or
/// failing, and runs its child, whose stdout is the extractor's; then exits with its status.
func publishing() throws -> Never {
    let testCase =
        try JSONValue.parse(ProcessInfo.processInfo.environment[caseVariable] ?? "").objectValue ?? JSONObject()
    let print = testCase.object("print")
    let request = FileHandle.standardInput.readDataToEndOfFile()
    let run = Extractor.run(request: request) { _ in
        if let before = print?.string("before") {
            printed(before)
        }
        if let child = testCase.object("child")?.array("command")?.compactMap(\.stringValue) {
            // Its stdout is the extractor's, as a child process's is.
            let process = Process()
            process.executableURL = URL(fileURLWithPath: child[0])
            process.arguments = Array(child.dropFirst())
            try process.run()
            process.waitUntilExit()
            if process.terminationStatus != 0 {
                throw DriverError("the child exited with \(process.terminationStatus)")
            }
        }
        if let fail = testCase.string("fail") {
            throw Extractor.fail(fail)
        }
        return try Extraction(entities: (testCase["entities"] ?? []).decode())
    }
    FileHandle.standardOutput.write(run.standardOutput)
    FileHandle.standardError.write(Data(run.standardError.utf8))
    if let after = print?.string("after") {
        printed(after)
    }
    exit(run.status)
}
