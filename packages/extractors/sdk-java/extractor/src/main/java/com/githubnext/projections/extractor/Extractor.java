package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.schema.ResultFile;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.function.Supplier;

/**
 * An extractor's entry point:
 *
 * <pre>{@code
 * public static void main(String[] args) {
 *     Extractor.run(request -> {
 *         Extraction extraction = new Extraction();
 *         for (String path : request.files()) {
 *             extraction.entities().add(new Entity().id("file:" + path).kind("file").label(path));
 *         }
 *         return extraction;
 *     });
 * }
 * }</pre>
 *
 * <p>It reads the request on stdin, runs the extractor, and writes its extraction (finished: items checked and in
 * order, the subject's presence filled in, the warnings beside it) on stdout. Every error is a failure report on stdout,
 * with the warnings so far: an {@link ExtractorFailedException} ({@link #fail}) as it says, any other in the SDK's
 * words alone (which stage failed, how a tool {@link Request#run} ran ended, or the exception's type), never its
 * message, which can hold a tool's output or a secret. The whole exception goes to stderr, the run's log, and the
 * extractor exits with status 1. <strong>To share why, throw {@link #fail} with a reason in your own words</strong>,
 * keeping tool output and secrets out of it.
 */
public final class Extractor {
    /** The status an extractor exits with when it fails. */
    private static final int FAILED = 1;

    private Extractor() {}

    /** What an extractor does: the request in, the extraction out. */
    @FunctionalInterface
    public interface Extract {
        /**
         * Extracts the examined revision.
         *
         * @param request the request
         * @return the extraction, which the entry point finishes and writes
         * @throws Exception the extractor failed
         */
        Extraction extract(Request request) throws Exception;
    }

    /**
     * Runs {@code extract} as the extractor process, then exits with its status: 0, or 1 when it failed.
     *
     * @param extract the extractor
     */
    public static void run(Extract extract) {
        run(extract, Summaries.SDK);
    }

    /**
     * Runs {@code extract} as the extractor process, then exits with its status: 0, or 1 when it failed.
     *
     * @param extract the extractor
     * @param summaries what a failure's summary shares of an exception the extractor doesn't throw with {@link #fail}:
     *     only the SDK's words by default
     */
    public static void run(Extract extract, Summaries summaries) {
        System.exit(run(extract, Request::readStdin, System.out, System.err, summaries));
    }

    /**
     * Runs {@code extract} as {@link #run(Extract)} does, on the request in {@code stdin}, writing to {@code stdout} and
     * {@code stderr}, and returns the status it would exit with: to test an extractor, or to run one in a process that
     * does more.
     *
     * @param extract the extractor
     * @param stdin the request
     * @param stdout where its extraction or failure report goes
     * @param stderr where its warnings and whole error go
     * @param summaries what a failure's summary shares of an exception the extractor doesn't throw with {@link #fail}
     * @return 0, or 1 when it failed
     */
    public static int run(Extract extract, InputStream stdin, OutputStream stdout, PrintStream stderr, Summaries summaries) {
        return run(extract, () -> Request.read(stdin), stdout, stderr, summaries);
    }

    private static int run(
            Extract extract, Supplier<Request> read, OutputStream stdout, PrintStream stderr, Summaries summaries) {
        Request request = null;
        try {
            request = read.get();
            request.logTo(stderr);
            Extraction extraction = request.finish(extract.extract(request));
            ByteArrayOutputStream document = new ByteArrayOutputStream();
            request.write(extraction, document);
            ResultFile target = Publishing.target(request);
            if (target != null && document.size() > target.maxBytes()) {
                // More than the runner reads: the extractor fails saying so instead, in the shared words.
                throw fail(Words.say(
                        Messages.RESULT_TOO_LARGE,
                        "bytes",
                        Integer.toString(document.size()),
                        "maxBytes",
                        Long.toString(target.maxBytes())));
            }
            Publishing.publish(target, document.toByteArray(), stdout);
            return 0;
        } catch (OutOfMemoryError exhausted) {
            throw exhausted;
        } catch (Throwable error) {
            // A stage's failure arrives wrapped in its stage's; the report is the failure's, stderr says which stage.
            ExtractorFailedException failure = failure(error);
            if (failure == null) {
                failure = fail(FailureSummary.of(error, summaries));
            }
            // The report first, from the SDK's words alone: what logging the exception runs (its toString, its
            // message) is its own code, which mustn't keep the report from being written.
            try {
                ByteArrayOutputStream report = new ByteArrayOutputStream();
                Output.writeJson(Output.report(failure, request == null ? List.of() : request.warnings()), report);
                Publishing.publish(Publishing.target(request), report.toByteArray(), stdout);
            } catch (RuntimeException unwritable) {
                // A stream whose reader has gone can't take the report; stderr still says why.
            }
            error(stderr, shown(error));
            return FAILED;
        }
    }

    /**
     * {@code extraction} checked and normalized in place, as {@link Request#finish} does it, without what a request
     * found of its subject: its {@code protocolVersion} and {@code schema}, its items listed in order of ID and each
     * checked for its basic shape, no ID shared, and its null optional fields left out. Read an extraction with it to
     * compare it as the runner reads it.
     *
     * @param extraction the extraction
     * @return the extraction
     * @throws IllegalArgumentException it isn't a well-formed extraction
     */
    public static Extraction normalize(Extraction extraction) {
        Normalization.normalize(extraction);
        return extraction;
    }

    /**
     * The failure to throw when the extractor fails for {@code summary}:
     * {@code throw Extractor.fail("No pom.xml or build.gradle in the project: set inputs.project");}.
     *
     * @param summary why, in your words: shared beyond the run's log, so keep tool output and secrets out of it
     * @return the failure
     */
    public static ExtractorFailedException fail(String summary) {
        return new ExtractorFailedException(summary, null);
    }

    /**
     * Writes {@code args} to stderr, the run's log, separated by spaces, on a line of their own. The way to write
     * diagnostics: stdout isn't the extraction's any more, but stderr is always the log. A warning that should be shown
     * with the projection is {@link Request#warn}'s, which reports it in the extraction.
     *
     * @param args what to write, each as {@link String#valueOf(Object)} says
     */
    public static void log(Object... args) {
        System.err.println(String.join(" ", Arrays.stream(args).map(String::valueOf).toList()));
    }

    /**
     * The failure to throw when the extractor fails for {@code summary}, the first error it found being {@code first}:
     * {@code throw Extractor.fail("The build failed with 2 errors", first);}.
     *
     * @param summary why, in your words: shared beyond the run's log, so keep tool output and secrets out of it
     * @param first the first error it found
     * @return the failure
     */
    public static ExtractorFailedException fail(String summary, Diagnostic first) {
        return new ExtractorFailedException(summary, first);
    }

    /** The {@link ExtractorFailedException} {@code error} is or is caused by, if any. */
    private static ExtractorFailedException failure(Throwable error) {
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable at = error; at != null && seen.add(at); at = at.getCause()) {
            if (at instanceof ExtractorFailedException failure) {
                return failure;
            }
        }
        return null;
    }

    /** {@code error} as the log shows it, with its type, causes and stack; its message when that can't be had. */
    private static String shown(Throwable error) {
        try {
            StringWriter written = new StringWriter();
            error.printStackTrace(new PrintWriter(written));
            return written.toString().stripTrailing();
        } catch (RuntimeException unshown) {
            return SummaryText.messageOf(error);
        }
    }

    /** Writes {@code error: message} to {@code stderr}, bounded as the runner reads it. */
    private static void error(PrintStream stderr, String message) {
        String line = "error: " + message;
        byte[] bytes = line.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > Contract.MAX_ERROR_BYTES) {
            String kept = new String(bytes, 0, Contract.MAX_ERROR_BYTES, StandardCharsets.UTF_8);
            while (kept.endsWith("\uFFFD")) {
                kept = kept.substring(0, kept.length() - 1);
            }
            // A word the cut falls inside is left out: a URL cut before its `@host` would keep credentials the runner's
            // redaction can't recognize.
            int end = kept.length();
            if (end < line.length() && !Character.isWhitespace(line.charAt(end))) {
                while (end > 0 && !Character.isWhitespace(kept.charAt(end - 1))) {
                    end--;
                }
            }
            line = kept.substring(0, end).stripTrailing();
        }
        stderr.println(line);
        stderr.flush();
    }
}
