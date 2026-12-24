package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonObject;

/**
 * What {@code Request.estimateTokens} does: estimates tokens with the estimator the definition's {@code tokens} names.
 */
final class RequestTokens {
    /** The SDK's name for estimating tokens with the definition's estimator, as its messages say it. */
    static final String FUNCTION = "estimateTokens";

    private RequestTokens() {}

    /**
     * Estimates how many tokens a language model counts in {@code text}, with the estimator version and family the
     * definition's {@code tokens} names ({@code family} overrides its family). A definition without a token estimator
     * is an error: the version is never implicit, so an extraction's estimates are the same in every release.
     *
     * @param definition the projection's definition
     * @param text the text
     * @param family the family to estimate for, or null for the definition's (or else the version's default)
     * @return the estimate
     * @throws IllegalStateException the definition names no token estimator
     * @throws IllegalArgumentException the version or family is unknown
     */
    static TokenEstimate estimate(JsonObject definition, String text, String family) {
        JsonObject settings = definition == null ? null : definition.object("tokens");
        String estimator = settings == null ? null : settings.string("estimator");
        if (estimator == null || estimator.isEmpty()) {
            throw new IllegalStateException(Words.say(Messages.TOKENS_NEED_ESTIMATOR, "function", FUNCTION));
        }
        return Tokens.estimate(text, estimator, family == null ? settings.string("family") : family);
    }
}
