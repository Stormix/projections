package com.githubnext.projections.extractors.spring;

/** The {@code spring-di} built-in as an extractor process, which {@link LiveTest} runs with tools of its own. */
public final class LiveExtractor {
    private LiveExtractor() {}

    /**
     * Runs the built-in: the request on stdin, the extraction on stdout.
     *
     * @param arguments none
     */
    public static void main(String[] arguments) {
        SpringDi.run(SpringDi::defaults);
    }
}
