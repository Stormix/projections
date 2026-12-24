package com.githubnext.projections.extractor.conformance;

import com.githubnext.projections.extractor.Tokens;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonValue;

/**
 * The token estimator's shared cases (packages/schemas/fixtures/token-estimates.json): a case's estimate, through the
 * SDK's public API alone. The pieces the pre-tokenizer splits its text into aren't its API, so the answer has none,
 * and the runner compares the estimate.
 */
final class TokensFamily {
    private TokensFamily() {}

    /** Answers a case: {@code {"expected": <estimate>}}. */
    static JsonValue answer(JsonObject testCase) {
        String text = testCase.string("text");
        String estimator = testCase.string("estimator");
        JsonObject expected = Tokens.estimate(text == null ? "" : text, estimator == null ? "" : estimator, testCase.string("family"))
                .json();
        return new JsonObject().with("expected", expected);
    }
}
