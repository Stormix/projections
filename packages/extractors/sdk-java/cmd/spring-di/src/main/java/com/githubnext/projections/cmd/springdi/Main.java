package com.githubnext.projections.cmd.springdi;

import com.githubnext.projections.extractors.spring.SpringDi;

/**
 * The {@code spring-di} built-in's program: the {@code projections-spring} library's default composition, run as the
 * extractor process. The CLI runs it with the repository's JDK, the request on stdin and the extraction on stdout.
 */
public final class Main {
    private Main() {}

    /**
     * Runs the built-in.
     *
     * @param arguments none
     */
    public static void main(String[] arguments) {
        SpringDi.run(SpringDi::defaults);
    }
}
