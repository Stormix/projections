package com.githubnext.projections.extractor;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * A tool's arguments as Windows passes them, which is as one command line that each program splits itself. Most
 * programs split it as Microsoft's C runtime does, so each argument is escaped for that, as Go's
 * {@code syscall.EscapeArg} escapes it, in the form the JDK's {@link ProcessBuilder} then passes on unchanged. An
 * argument the JDK would change, and one a batch file's {@code cmd.exe} would read as syntax, are refused: they couldn't
 * reach the tool as given (.decisions/0033-no-shell-string-parsing.md).
 */
final class WindowsArguments {
    /** The characters {@code cmd.exe} reads as syntax in a batch file's arguments, wherever they are. */
    private static final String BATCH_SYNTAX = "\"%&|<>^!\r\n";

    private WindowsArguments() {}

    /**
     * {@code arguments}, each escaped for the C runtime's splitting, for {@code program}, the file Windows runs.
     *
     * @throws IllegalArgumentException an argument can't reach the tool as given: one the JDK would requote, or, for a
     *     batch file ({@code .cmd}, {@code .bat}), one holding what {@code cmd.exe} reads as syntax
     */
    static List<String> escaped(String program, List<String> arguments) {
        boolean batch = batch(program);
        List<String> escaped = new ArrayList<>();
        for (int index = 0; index < arguments.size(); index++) {
            String argument = arguments.get(index);
            if (batch && argument.chars().anyMatch(character -> BATCH_SYNTAX.indexOf(character) >= 0)) {
                throw new IllegalArgumentException("Argument " + (index + 1) + " of a batch file holds a character cmd.exe reads as "
                        + "syntax (\" % & | < > ^ ! or a line break), which no argument list can pass to it as given: run cmd.exe "
                        + "itself with the command line you mean, or a program rather than a batch file");
            }
            escaped.add(escaped(argument, index));
        }
        return escaped;
    }

    /** Whether {@code program} is a batch file, which Windows runs through {@code cmd.exe}. */
    static boolean batch(String program) {
        String name = program.toLowerCase(Locale.ROOT);
        return name.endsWith(".cmd") || name.endsWith(".bat");
    }

    /**
     * {@code argument} as the C runtime reads it back: quoted when it is empty or holds a space or tab; a quote escaped
     * with a backslash, and the backslashes before a quote (or the closing quote) doubled. The JDK passes that on as it
     * is, except a quoted argument that ends with a backslash, which it would quote again: one with a space or tab that
     * ends with a backslash is refused.
     */
    static String escaped(String argument, int index) {
        if (argument.isEmpty()) {
            return "\"\"";
        }
        boolean space = argument.indexOf(' ') >= 0 || argument.indexOf('\t') >= 0;
        boolean backslash = argument.indexOf('"') >= 0 || argument.indexOf('\\') >= 0;
        if (!space && !backslash) {
            return argument;
        } else if (space && argument.endsWith("\\")) {
            throw new IllegalArgumentException("Argument " + (index + 1) + " holds a space or tab and ends with a backslash, "
                    + "which the JDK can't pass to a program on Windows as given: leave out the trailing backslash");
        }
        StringBuilder escaped = new StringBuilder(argument.length() + 2);
        if (space) {
            escaped.append('"');
        }
        int slashes = 0;
        for (int at = 0; at < argument.length(); at++) {
            char character = argument.charAt(at);
            if (character == '\\') {
                slashes++;
            } else if (character == '"') {
                escaped.append("\\".repeat(slashes + 1));
                slashes = 0;
            } else {
                slashes = 0;
            }
            escaped.append(character);
        }
        if (space) {
            escaped.append('"');
        }
        return escaped.toString();
    }
}
