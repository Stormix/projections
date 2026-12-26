package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * The built-in's failures, as it reports them: a summary in its own words of what went wrong and what to do, and the
 * error itself as the first error's message, which stays in the run's log
 * (.decisions/0034-failure-summaries-are-the-sdks-words.md).
 */
final class Failures {
    /** The summary of a source that maps entities but doesn't parse. */
    private static final String UNPARSED =
            "A JPA source doesn't parse: fix its syntax, or leave it out with inputs.exclude";

    private Failures() {}

    /**
     * {@code error} reported as failing for {@code summary}, its own text the first error's message, at {@code path}
     * when it names one. An error that already reports a failure is kept, so the more precise summary wins.
     */
    static RuntimeException failing(String summary, String path, Throwable error) {
        ExtractorFailedException failed = failure(error);
        if (failed != null) {
            return failed;
        }
        Diagnostic first = Diagnostic.of(message(error));
        return Extractor.fail(summary, path == null ? first : first.at(path));
    }

    /** The failure of a source that maps entities but doesn't parse: located at the line it names. */
    static ExtractorFailedException unparsed(Unreadable error) {
        return Extractor.fail(UNPARSED, Diagnostic.of(error.reason()).at(error.path(), error.line()));
    }

    /** The failure {@code error} is or is caused by, if any. */
    private static ExtractorFailedException failure(Throwable error) {
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable at = error; at != null && seen.add(at); at = at.getCause()) {
            if (at instanceof ExtractorFailedException failed) {
                return failed;
            }
        }
        return null;
    }

    /** {@code error}'s message and its causes', joined with {@code ": "}, as Rust's {@code {error:#}} writes them. */
    static String message(Throwable error) {
        List<String> messages = new ArrayList<>();
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable at = error; at != null && seen.add(at); at = at.getCause()) {
            if (at.getMessage() != null && !at.getMessage().isEmpty()) {
                messages.add(at.getMessage());
            }
        }
        return String.join(": ", messages);
    }
}
