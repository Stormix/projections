package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;

/**
 * A token estimate: how many tokens a language model is estimated to count in a text, the range a real count is
 * expected to fall in, and the estimator version and family that made it.
 *
 * @param estimate the estimated number of tokens
 * @param low the low end of the range a real count is expected to fall in
 * @param high the high end of the range a real count is expected to fall in
 * @param estimator the estimator version that made the estimate, one of {@link Tokens#ESTIMATORS}
 * @param family the family the estimate is for, such as {@code o200k}
 */
public record TokenEstimate(long estimate, long low, long high, String estimator, String family) {
    /**
     * The estimate as JSON, as every SDK writes it: {@code {"estimate", "low", "high", "estimator", "family"}}.
     *
     * @return a new object
     */
    public JsonObject json() {
        return new JsonObject()
                .with("estimate", JsonNumber.of(estimate))
                .with("low", JsonNumber.of(low))
                .with("high", JsonNumber.of(high))
                .with("estimator", estimator)
                .with("family", family);
    }
}
