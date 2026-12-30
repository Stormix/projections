// The Swift SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case, `{"family", "case"}`,
// on stdin and writes `{"value"}` or `{"error"}` on stdout. Every case runs in this process through the SDK's public
// API alone, but a result case, whose extractor runs as a process of its own (`--result`), printing to its stdout.
import Foundation
import ProjectionsExtractor

/// The environment variable that hands a result case to the extractor this driver runs as.
let caseVariable = "PROJECTIONS_CONFORMANCE_CASE"
/// The argument that runs this driver as a result case's extractor.
let resultArgument = "--result"
/// How many characters of what a failed tool wrote a failures case's `quote` keeps.
let quotedCharacters = 60

/// An error a case raises, as a Swift extractor raises its own: a message, wrapping the error that caused it.
struct DriverError: ChainedError, CustomStringConvertible, @unchecked Sendable {
    let description: String
    let underlyingError: (any Error)?

    init(_ message: String, wrapping underlying: (any Error)? = nil) {
        description = message
        underlyingError = underlying
    }
}

/// An error's message, as the driver answers it.
func message(_ error: any Error) -> String {
    if let error = error as? ProtocolError {
        return error.message
    }
    return String(describing: error)
}

func string(_ value: JSONValue?) -> JSONValue {
    value ?? .null
}

/// A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
/// failure or extraction run, as an extractor written in Swift would.
func protocolCase(_ testCase: JSONObject) throws -> JSONValue {
    let text = testCase.string("stdinText") ?? testCase["stdin"].map(\.json) ?? ""
    let request = try Request(json: text)
    if let accessors = testCase.array("accessors") {
        var values = JSONObject()
        for name in accessors.compactMap(\.stringValue) {
            values[name] = try accessor(request, name)
        }
        return .object(values)
    }
    var checked: [JSONValue] = []
    for check in testCase.array("checks") ?? [] {
        let parts = check.arrayValue?.compactMap(\.stringValue) ?? []
        switch parts.first {
        case "subjectExists": checked.append(.bool(try request.subjectExists(parts[1])))
        case "subjectMatches": checked.append(.bool(try request.subjectMatches(parts[1])))
        default: throw DriverError("no check \(parts.first ?? "")")
        }
    }
    try warnings(request, testCase)
    if let fail = testCase.array("fail") {
        return .object(request.failureReport(try failure(fail)))
    }
    guard let result = testCase.object("result") else {
        return .array(checked)
    }
    return try JSONValue.parse(request.encode(request.finish(result)))
}

/// A case's accessor, by its TypeScript name.
func accessor(_ request: Request, _ name: String) throws -> JSONValue {
    switch name {
    case "project": .string(request.project)
    case "repositoryRoot": .string(try request.repositoryRoot)
    case "root": .string(try request.root)
    case "checkout": string(request.checkout.map(JSONValue.string))
    case "cacheDirectory": string(request.cacheDirectory.map(JSONValue.string))
    case "id": string(request.id.map(JSONValue.string))
    case "definition": .object(request.definition)
    case "inputs": .object(request.inputs)
    case "trusted": .bool(request.trusted)
    default: throw DriverError("no accessor \(name)")
    }
}

func warnings(_ request: Request, _ testCase: JSONObject) throws {
    for warning in testCase.array("warnings") ?? [] {
        try request.warn(Diagnostic(json: warning, label: "A warning"))
    }
}

func failure(_ fail: [JSONValue]) throws -> ExtractorFailure {
    let summary = fail.first?.stringValue ?? ""
    return Extractor.fail(
        summary, first: try fail.dropFirst().first.map { try Diagnostic(json: $0, label: "The first error") })
}

/// A round-trip case: a request or an extraction read into the SDK's types and written again.
func roundTrip(_ testCase: JSONObject) throws -> JSONValue {
    let value = testCase["value"] ?? .null
    if testCase.string("message") == "request" {
        return try JSONValue(encoding: Request(json: value.json).message)
    }
    return try JSONValue(encoding: value.decode(as: Extraction.self))
}

/// A contract case: the value the SDK uses for the constant the case names.
func contract(_ testCase: JSONObject) throws -> JSONValue {
    switch testCase.string("name") {
    case "protocolVersion": .number(JSONNumber(Contract.protocolVersion))
    case "defaultSchema": .string(Contract.defaultSchema)
    case "maxWarnings": .number(JSONNumber(Contract.maxWarnings))
    case "maxBasisParts": .number(JSONNumber(Contract.maxBasisParts))
    case "maxBasisPartBytes": .number(JSONNumber(Contract.maxBasisPartBytes))
    case "maxRequestBytes": .number(JSONNumber(Contract.maxRequestBytes))
    case "defaultStdout": .number(JSONNumber(Contract.defaultStdout))
    case "maxStdout": .number(JSONNumber(Contract.maxStdout))
    case "maxStderr": .number(JSONNumber(Contract.maxStderr))
    case "maxErrorBytes": .number(JSONNumber(Contract.maxErrorBytes))
    case let name: throw DriverError("The SDK has no constant \(name ?? "")")
    }
}

let families: [String: (JSONObject) throws -> JSONValue] = [
    "protocol": protocolCase,
    "scope-globs": protocolCase,
    "round-trip": roundTrip,
    "contract": contract,
    "failures": failures,
    "result": result,
    "tokens": tokens,
    "composition": composition,
    "preservation": preservation,
    "well-formed": wellFormed,
]

if CommandLine.arguments.dropFirst().first == resultArgument {
    try publishing()
}
let given = try JSONValue.parse(FileHandle.standardInput.readDataToEndOfFile()).objectValue ?? JSONObject()
var answer = JSONObject()
let family = given.string("family") ?? ""
if let run = families[family] {
    do {
        answer["value"] = try run(given.object("case") ?? JSONObject())
    } catch {
        answer["error"] = .string(message(error))
    }
} else {
    answer["error"] = .string("this driver has no family \(family)")
}
FileHandle.standardOutput.write(Data(JSONValue.object(answer).json.utf8))
