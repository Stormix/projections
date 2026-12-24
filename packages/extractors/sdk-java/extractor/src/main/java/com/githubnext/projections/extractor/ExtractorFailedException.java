package com.githubnext.projections.extractor;

/**
 * The extractor failed: why ({@link #summary()}) and the first error it found ({@link #first()}). Thrown from an
 * extractor ({@code throw Extractor.fail("The build failed", first)}), the entry point writes it as a failure report on
 * stdout, with the warnings reported so far, so the runner names it as the reason rather than a line of stderr.
 */
public final class ExtractorFailedException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    /** Why the extractor failed. */
    private final String summary;

    /** The first error it found, when it has one. */
    private final transient Diagnostic first;

    /**
     * A failure for {@code summary}, its first error {@code first}.
     *
     * @param summary why the extractor failed, in your words: shared beyond the run's log, so keep tool output and
     *     secrets out of it
     * @param first the first error it found; null when none
     * @throws IllegalArgumentException the summary is blank, or the first error has no message
     */
    public ExtractorFailedException(String summary, Diagnostic first) {
        super(text(summary, first));
        if (summary == null || summary.isBlank()) {
            throw new IllegalArgumentException(
                    Words.say(Messages.FAIL_NEEDS_SUMMARY, "function", "Extractor.fail", "summary", Words.quoted(summary)));
        }
        this.summary = summary;
        this.first = first == null ? null : first.checked("The first error");
    }

    /**
     * Why the extractor failed.
     *
     * @return the summary
     */
    public String summary() {
        return summary;
    }

    /**
     * The first error it found.
     *
     * @return the error, or null when it has none
     */
    public Diagnostic first() {
        return first;
    }

    /** The failure as the extractor's stderr says it: its summary, then its first error. */
    private static String text(String summary, Diagnostic first) {
        if (first == null || summary == null) {
            return summary;
        }
        boolean stopped = !summary.isEmpty() && ".!?:".indexOf(summary.charAt(summary.length() - 1)) >= 0;
        return summary + (stopped ? "" : ".") + " First: " + first;
    }
}
