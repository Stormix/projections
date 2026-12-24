package com.githubnext.projections.extractor;

/** A stage of a composition failed: {@link #stageName()} names it, and the cause is its failure. */
public final class StageFailedException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final String stageName;

    /**
     * The stage {@code stageName} failed with {@code cause}.
     *
     * @param stageName the stage that failed
     * @param cause its failure
     */
    public StageFailedException(String stageName, Throwable cause) {
        super("The stage `" + stageName + "` failed: " + (cause == null ? null : cause.getMessage()), cause);
        this.stageName = stageName;
    }

    /**
     * The stage that failed.
     *
     * @return its name
     */
    public String stageName() {
        return stageName;
    }
}
