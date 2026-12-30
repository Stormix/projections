import ProjectionsExtractor
import ProjectionsExtractorTesting

/// A stage that records its name in the run's context; one named `fails` fails.
func recording(_ name: String) -> Stage<[String]> {
    Stage(name) { ran in
        if name == "fails" {
            throw DriverError("the stage `fails` ran")
        }
        ran.append(name)
    }
}

/// A composition case: its stages composed by its operations; the stages' names, or with `run`, the names the run
/// recorded.
func composition(_ testCase: JSONObject) throws -> JSONValue {
    let names = { (value: JSONValue?) in value?.arrayValue?.compactMap(\.stringValue) ?? [] }
    var pipeline = try Pipeline(names(testCase["stages"]).map(recording))
    for operation in (testCase.array("operations") ?? []).compactMap(\.arrayValue) {
        let name = operation[1].stringValue ?? ""
        switch operation[0].stringValue {
        case "before"?: pipeline = try pipeline.before(name, names(operation[2]).map(recording))
        case "after"?: pipeline = try pipeline.after(name, names(operation[2]).map(recording))
        case "replace"?: pipeline = try pipeline.replacing(name, with: recording(operation[2].stringValue ?? ""))
        case "without"?: pipeline = try pipeline.without(name)
        case let kind: throw DriverError("No composition operation \(kind ?? "")")
        }
    }
    guard testCase["run"] == true else {
        return .array(pipeline.names.map(JSONValue.string))
    }
    var ran: [String] = []
    try pipeline.run(&ran)
    return .array(ran.map(JSONValue.string))
}

/// A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time, when
/// the case has it), each read afresh; the IDs the extension adds.
func preservation(_ testCase: JSONObject) throws -> JSONValue {
    var runs = 0
    let composed = try Preservation.compose(
        builtIn: { try (testCase["builtIn"] ?? .null).decode() },
        extend: {
            runs += 1
            let drawn = runs > 1 && testCase.contains("again") ? testCase["again"] : testCase["extended"]
            return try (drawn ?? .null).decode()
        }
    )
    return ["added": .array(composed.added.map(JSONValue.string))]
}

/// A well-formed case: the harness over one extraction, as the built-in's and the extension's alike.
func wellFormed(_ testCase: JSONObject) throws -> JSONValue {
    let extraction = testCase["extraction"] ?? .null
    _ = try Preservation.compose(builtIn: { try extraction.decode() }, extend: { try extraction.decode() })
    return ["wellFormed": true]
}
