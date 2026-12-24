package com.githubnext.projections.extractor;

/** A tool that didn't start: it doesn't exist, isn't executable, or its working directory is missing. */
public final class ToolNotStartedException extends ToolException {
    private static final long serialVersionUID = 1L;

    /** What a summary says of one whose tool isn't known. */
    static final String UNNAMED = "A tool could not start";

    /**
     * The tool {@code tool}, which didn't start because of {@code cause}.
     *
     * @param tool the tool, as the command named it
     * @param cause why it didn't; null when not known
     */
    public ToolNotStartedException(String tool, Throwable cause) {
        super("Could not start " + tool, tool, cause);
    }
}
