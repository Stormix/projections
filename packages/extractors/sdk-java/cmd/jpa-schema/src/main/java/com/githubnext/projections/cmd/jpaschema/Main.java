package com.githubnext.projections.cmd.jpaschema;

import com.githubnext.projections.extractors.jpa.JpaSchema;

/**
 * The {@code jpa-schema} built-in's program: the {@code jpa} library's default composition, run as the extractor
 * process. The CLI runs it with the machine's Java, the request on stdin and the extraction on stdout.
 */
public final class Main {
    private Main() {}

    /**
     * Runs the built-in.
     *
     * @param arguments none
     */
    public static void main(String[] arguments) {
        JpaSchema.run(JpaSchema::defaults);
    }
}
