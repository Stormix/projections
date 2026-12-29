import ProjectionsExtractor

/// A tokens case: the estimate for its text, estimator and family, `{"expected": <estimate>}`.
func tokens(_ testCase: JSONObject) throws -> JSONValue {
    let estimate = try Tokens.estimate(
        testCase.string("text") ?? "", estimator: testCase.string("estimator") ?? "", family: testCase.string("family"))
    return ["expected": try JSONValue(encoding: estimate)]
}
