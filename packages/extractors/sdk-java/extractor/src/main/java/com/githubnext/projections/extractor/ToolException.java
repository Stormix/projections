package com.githubnext.projections.extractor;

/**
 * A tool that couldn't run to a usable result: it didn't start ({@link ToolNotStartedException}), failed
 * ({@link ToolFailedException}), wrote more than the extraction may read ({@link ToolOutputTooLargeException}), or
 * wrote stdout that isn't UTF-8.
 */
public class ToolException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    /** The tool, as the command named it; null when not known. */
    private final String tool;

    /** What the extractor was doing, as its command's purpose said it, on one line; null when it said nothing. */
    private String purpose;

    /**
     * A tool that couldn't run, saying why.
     *
     * @param message why
     */
    public ToolException(String message) {
        this(message, null, null);
    }

    /**
     * The tool {@code tool} that couldn't run, saying why, because of {@code cause}.
     *
     * @param message why
     * @param tool the tool, as the command named it; null when not known
     * @param cause what failed; null when nothing did
     */
    public ToolException(String message, String tool, Throwable cause) {
        super(message, cause);
        this.tool = tool;
    }

    /**
     * The tool, as the command named it.
     *
     * @return the tool, or null when not known
     */
    public String tool() {
        return tool;
    }

    /**
     * What the extractor was doing when the tool failed, as its {@link ToolCommand#purpose(String)} said it, on one
     * line. A failure's summary leads with it.
     *
     * @return the purpose, or null when it said nothing
     */
    public String purpose() {
        return purpose;
    }

    void purpose(String purpose) {
        this.purpose = purpose;
    }
}
