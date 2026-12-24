package com.githubnext.projections.extractor;

/**
 * A tool that wrote more to stdout than the extraction may read: not a missing or broken tool, so its message says
 * which setting (the definition's {@code execution.maxOutputBytes}, or the command's {@link ToolCommand#maxStdout})
 * raises the limit, or that none can.
 */
public final class ToolOutputTooLargeException extends ToolException {
    private static final long serialVersionUID = 1L;

    /** What a summary says of one whose tool isn't known. */
    static final String UNNAMED = "A tool wrote more to stdout than the extraction may read";

    private final int limit;
    private final Long written;
    private final Integer extractionLimit;

    /**
     * The tool {@code tool}, which wrote {@code written} bytes, past {@code limit}: its command's own
     * {@link ToolCommand#maxStdout} when {@code extractionLimit}, the extraction's limit, is above it.
     *
     * @param tool the tool, as the command named it
     * @param limit the limit it was held to, in bytes
     * @param written how much it wrote, or null when that was more than {@link Contract#MAX_STDOUT}
     * @param extractionLimit the extraction's limit when {@code limit} is the command's own, lower one; null when
     *     {@code limit} is the extraction's
     */
    public ToolOutputTooLargeException(String tool, int limit, Long written, Integer extractionLimit) {
        super(described(tool, limit, written, extractionLimit), tool, null);
        this.limit = limit;
        this.written = written;
        this.extractionLimit = extractionLimit;
    }

    /**
     * The limit the tool was held to.
     *
     * @return the limit, in bytes
     */
    public int limit() {
        return limit;
    }

    /**
     * How much the tool wrote.
     *
     * @return the bytes, or null when that was more than {@link Contract#MAX_STDOUT}
     */
    public Long written() {
        return written;
    }

    /**
     * The extraction's limit when the command's own, lower {@link ToolCommand#maxStdout} was {@link #limit()}.
     *
     * @return the limit, or null when {@link #limit()} is the extraction's
     */
    public Integer extractionLimit() {
        return extractionLimit;
    }

    /**
     * What {@code tool} writing {@code written} bytes, over {@code limit}, says: the command's own limit when that was
     * the limit, below {@code extractionLimit}, else the definition's {@code execution.maxOutputBytes}.
     */
    static String described(String tool, int limit, Long written, Integer extractionLimit) {
        String max = ToolRunner.size(Contract.MAX_STDOUT);
        if (written != null && extractionLimit != null) {
            String held = tool + " wrote " + written + " bytes (" + ToolRunner.size(written)
                    + ") to stdout, more than the command's limit of " + limit + " bytes (" + ToolRunner.size(limit)
                    + "), which its maxStdout sets";
            if (written <= extractionLimit) {
                return held + ": set maxStdout to at least " + written + " (it may be up to the extraction's limit of "
                        + extractionLimit + " bytes, " + ToolRunner.size(extractionLimit) + ")";
            } else {
                return held + ": set maxStdout and execution.maxOutputBytes to at least " + written
                        + " (execution.maxOutputBytes may be up to " + Contract.MAX_STDOUT + ", " + max + ")";
            }
        } else if (written == null) {
            return tool + " wrote more than " + Contract.MAX_STDOUT + " bytes (" + max
                    + ") to stdout, the most execution.maxOutputBytes may allow: narrow what the projection extracts"
                    + " (its inputs or execution.scope) or split it into several";
        } else {
            return tool + " wrote " + written + " bytes (" + ToolRunner.size(written)
                    + ") to stdout, more than the extraction's limit of " + limit + " bytes (" + ToolRunner.size(limit)
                    + "), which execution.maxOutputBytes sets: set execution.maxOutputBytes to at least " + written
                    + " (it may be up to " + Contract.MAX_STDOUT + ", " + max + ")";
        }
    }
}
