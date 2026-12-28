package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.ToolException;
import com.githubnext.projections.extractor.ToolFailedException;
import com.githubnext.projections.extractor.ToolNotStartedException;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A tool's error in the words spring-di's failures have always said it, and every launch's ({@link SpringLaunch}): which
 * tool failed and how, after what the extractor was doing ({@code Extractor tool gradle failed: gradle exited with exit
 * code 1: …}), and, for one that didn't start, that it should be installed and the system's reason. A failure's first
 * error is that, after the extractor's own context.
 */
final class ToolErrors {
    /** Whether this is Windows, where wrappers are {@code .bat} or {@code .cmd} files and programs {@code .exe} ones. */
    static final boolean WINDOWS = File.separatorChar == '\\';

    /** The executable suffix of the JDK's tools here. */
    static final String EXECUTABLE_SUFFIX = WINDOWS ? ".exe" : "";

    /**
     * The POSIX errors that mean a tool isn't there, or can't be run, as Rust's {@code ErrorKind} classifies them:
     * no such file ({@code ENOENT}), and permission denied ({@code EPERM}, {@code EACCES}).
     */
    private static final Set<Integer> MISSING_POSIX = Set.of(1, 2, 13);

    /**
     * The Windows errors that mean the same, as Rust's {@code ErrorKind} classifies them: not found (no such file or
     * path, an invalid drive, a bad network path or name) and access denied.
     */
    private static final Set<Integer> MISSING_WINDOWS = Set.of(2, 3, 5, 15, 53, 67);

    /** The system error a program PATH doesn't hold is: no such file. */
    private static final int NOT_FOUND = 2;

    /**
     * How the JDK says why a program didn't start, with the system's error and its reason:
     * {@code Cannot run program "x": error=2, No such file or directory}, or from Java 23
     * {@code Cannot run program "x": Exec failed, error: 2 (No such file or directory)}.
     */
    private static final Pattern SYSTEM_ERROR =
            Pattern.compile("error=(\\d+), ([^\\n]*)$|error: (\\d+) \\(([^)\\n]*)\\)\\s*$");

    /** How the system says a file isn't there. */
    private static final String NO_SUCH_FILE = "No such file or directory";

    /** The marker before the helper's diagnosis of its failure, the last thing it writes ({@code Launch.FAILURE_MARKER}). */
    static final String FAILURE_MARKER = "Projections.Spring failure:";

    private ToolErrors() {}

    /** Whether {@code error} is a failure to start a tool: it isn't there, or can't be run. */
    static boolean missing(ToolException error) {
        return missing(error, WINDOWS);
    }

    /** Whether {@code error} is a failure to start a tool on Windows ({@code windows}) or a POSIX system. */
    static boolean missing(ToolException error, boolean windows) {
        Set<Integer> missing = windows ? MISSING_WINDOWS : MISSING_POSIX;
        return error instanceof ToolNotStartedException && missing.contains(systemError(error.getCause()));
    }

    /**
     * {@code error}, said as {@link #said}, after the explicit toolchain {@code requirement} when the tool,
     * {@code executable}, didn't start.
     */
    static String unavailable(ToolException error, String executable, String requirement) {
        String said = said(error);
        return missing(error) ? requirement + "; `" + executable + "` could not be run: " + said : said;
    }

    /** {@code error} in the words of the tool's error: which tool failed and how, after what the extractor was doing. */
    static String said(ToolException error) {
        String purpose = error.purpose() == null ? "" : error.purpose() + " failed: ";
        if (error instanceof ToolNotStartedException) {
            String advice = missing(error) ? "; install the selected ecosystem's required tool explicitly" : "";
            return "Extractor tool " + error.tool() + " failed" + advice + ": " + purpose + "Could not start "
                    + error.tool() + ": " + reason(error.getCause());
        }
        return "Extractor tool " + error.tool() + " failed: " + purpose + error.getMessage();
    }

    /** The failure for {@code summary}, its first error {@code first}: shared beyond the run's log is the summary. */
    static ExtractorFailedException failing(String summary, String first) {
        return Extractor.fail(summary, Diagnostic.of(first));
    }

    /**
     * The diagnosis the helper wrote before it failed, as {@code error} says: the first line after the last
     * {@link #FAILURE_MARKER} its stderr holds, whatever the application wrote before or after it; null when it wrote
     * none.
     */
    static String diagnosis(ToolException error) {
        if (!(error instanceof ToolFailedException failed)) {
            return null;
        }
        String stderr = new String(failed.stderr(), StandardCharsets.UTF_8);
        int marker = stderr.lastIndexOf(FAILURE_MARKER);
        if (marker < 0) {
            return null;
        }
        return stderr.substring(marker + FAILURE_MARKER.length())
                .lines()
                .map(String::strip)
                .filter(line -> !line.isEmpty())
                .findFirst()
                .orElse(null);
    }

    /** The system's reason a tool didn't start, as the system says it: {@code No such file or directory (os error 2)}. */
    private static String reason(Throwable cause) {
        if (cause == null) {
            return NO_SUCH_FILE + " (os error " + NOT_FOUND + ")";
        }
        Matcher found = SYSTEM_ERROR.matcher(String.valueOf(cause.getMessage()));
        if (found.find()) {
            return said(found) + " (os error " + code(found) + ")";
        }
        return String.valueOf(cause.getMessage());
    }

    /** The system error a tool that didn't start because of {@code cause} had: none on PATH is no such file. */
    private static int systemError(Throwable cause) {
        if (cause == null) {
            return NOT_FOUND;
        }
        Matcher found = SYSTEM_ERROR.matcher(String.valueOf(cause.getMessage()));
        return found.find() ? Integer.parseInt(code(found)) : -1;
    }

    /** The system error's number {@code found} holds, in either of the JDK's forms. */
    private static String code(Matcher found) {
        return found.group(1) != null ? found.group(1) : found.group(3);
    }

    /** The system's reason {@code found} holds, in either of the JDK's forms. */
    private static String said(Matcher found) {
        return found.group(1) != null ? found.group(2) : found.group(4);
    }
}
