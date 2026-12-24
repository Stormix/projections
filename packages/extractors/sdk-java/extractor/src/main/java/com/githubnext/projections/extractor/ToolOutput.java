package com.githubnext.projections.extractor;

/**
 * What a tool that ran and succeeded (exited with 0) wrote: its stdout in full, and the end of its stderr. A tool that
 * fails is a {@link ToolFailedException}.
 *
 * @param stdout everything the tool wrote to stdout, as UTF-8 text
 * @param stderr the end of what the tool wrote to stderr: its last {@link Contract#MAX_STDERR} bytes, after
 *     {@code [earlier output omitted]} when it wrote more and from the start of a line, decoded as UTF-8 with invalid
 *     bytes replaced
 */
public record ToolOutput(String stdout, String stderr) {}
