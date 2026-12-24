package com.githubnext.projections.extractor;

import java.nio.charset.StandardCharsets;

/**
 * A tool that ran and failed (exited with a status other than 0), with what it wrote: {@link #said()} is what it said
 * about its failure, which the message ends with.
 */
public final class ToolFailedException extends ToolException {
    private static final long serialVersionUID = 1L;

    /** What a failure's summary says of one made without the tool's name. */
    static final String UNNAMED = "A tool failed";

    private final int exitCode;
    private final byte[] stdout;
    private final byte[] stderr;

    /**
     * The tool {@code tool}, which exited with {@code exitCode} after writing these.
     *
     * @param tool the tool, as the command named it
     * @param exitCode its exit code
     * @param stdout what it wrote to stdout, up to the limit it was held to
     * @param stderr the end of what it wrote to stderr, as {@link ToolOutput#stderr()} keeps it
     */
    public ToolFailedException(String tool, int exitCode, byte[] stdout, byte[] stderr) {
        super(tool + " exited with exit code " + exitCode + ": " + saidBy(stdout, stderr), tool, null);
        this.exitCode = exitCode;
        this.stdout = stdout.clone();
        this.stderr = stderr.clone();
    }

    /**
     * The tool's exit code. A tool a signal stopped has 128 and the signal's number, as the JDK reports it.
     *
     * @return the exit code
     */
    public int exitCode() {
        return exitCode;
    }

    /**
     * What the tool wrote to stdout, up to the limit it was held to.
     *
     * @return the bytes
     */
    public byte[] stdout() {
        return stdout.clone();
    }

    /**
     * The end of what the tool wrote to stderr, as {@link ToolOutput#stderr()} keeps it.
     *
     * @return the bytes
     */
    public byte[] stderr() {
        return stderr.clone();
    }

    /**
     * What the tool said about its failure: the end of its stderr or, for a tool that reports errors on stdout as Maven
     * does, of its stdout; its last 3 KiB, from the start of a line, so it fits the stderr the runner shows. A tool says
     * why it failed last, after its warnings.
     *
     * @return what it said
     */
    public String said() {
        return saidBy(stdout, stderr);
    }

    private static String saidBy(byte[] stdout, byte[] stderr) {
        // Stderr says nothing when it is blank, or is only the note that its end was kept and nothing but blank lines of
        // it were; only then is stdout, which can be far longer, read.
        String said = new String(stderr, StandardCharsets.UTF_8);
        boolean blank = said.startsWith(Limits.OMITTED)
                ? said.substring(Limits.OMITTED.length()).isBlank()
                : said.isBlank();
        if (blank) {
            String written = new String(stdout, StandardCharsets.UTF_8);
            if (!written.isBlank()) {
                said = written;
            }
        }
        return ToolRunner.end(said.replaceFirst("^[\\n\\r]+", ""), Limits.SHOWN_BYTES);
    }
}
