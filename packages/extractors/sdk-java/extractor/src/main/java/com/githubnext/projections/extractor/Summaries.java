package com.githubnext.projections.extractor;

/**
 * What a failure report's summary shares of an exception the extractor doesn't throw with {@link Extractor#fail}
 * (.decisions/0034-failure-summaries-are-the-sdks-words.md). Either way the exception goes to stderr, the run's log the
 * summary points to.
 */
public enum Summaries {
    /**
     * Only the SDK's words, the default: which stage failed, which tool and how, else the exception's type. Throw
     * {@link Extractor#fail} to share a reason.
     */
    SDK,

    /**
     * The exception's message, then each cause's, outermost first, a tool's error still said only in the SDK's words.
     * The messages are shared beyond the run's log (a pull request comment, a CI artifact): you are responsible for none
     * of them holding a tool's output or a secret.
     */
    MESSAGES,
}
