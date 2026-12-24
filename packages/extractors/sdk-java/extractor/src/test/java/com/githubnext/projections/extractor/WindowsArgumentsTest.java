package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;

import com.githubnext.projections.extractor.TestRunner.Test;
import java.util.ArrayList;
import java.util.List;

/** A tool's arguments escaped for Windows, checked on every platform by splitting them back as the C runtime does. */
final class WindowsArgumentsTest {
    @Test
    void escapesEachArgumentSoTheCRuntimeReadsItBack() {
        List<String> arguments = List.of(
                "plain", "", "a b", "tab\there", "select(.name == \"a b\")", "\"quoted\"", "back\\slash", "\\\\server\\share",
                "ends\\", "x\\\"y", "a \\\"b\\\\\" c", "\" --injected", "C:\\Program Files\\tool");
        List<String> escaped = WindowsArguments.escaped("C:\\tools\\jq.exe", arguments);
        assertEqual(arguments, split(String.join(" ", escaped)));
        assertEqual("\"select(.name == \\\"a b\\\")\"", escaped.get(4));
    }

    @Test
    void refusesWhatCantReachTheToolAsGiven() {
        assertThrows(IllegalArgumentException.class, () -> WindowsArguments.escaped("tool.exe", List.of("C:\\a dir\\")));
        for (String argument : List.of("a&b", "100%", "x|y", "\"", "a^b", "line\nbreak")) {
            assertThrows(IllegalArgumentException.class, () -> WindowsArguments.escaped("C:\\bin\\npm.CMD", List.of(argument)));
        }
        assertEqual(List.of("a b"), WindowsArguments.escaped("run.bat", List.of("a b")).stream().map(WindowsArgumentsTest::unquoted).toList());
    }

    private static String unquoted(String argument) {
        return split(argument).get(0);
    }

    /** A command line's arguments as Microsoft's C runtime splits it (after 2008: {@code ""} in quotes is a quote). */
    private static List<String> split(String line) {
        List<String> arguments = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        boolean quoted = false;
        boolean started = false;
        for (int at = 0; at < line.length(); at++) {
            char character = line.charAt(at);
            if (character == '\\') {
                int slashes = 0;
                while (at < line.length() && line.charAt(at) == '\\') {
                    slashes++;
                    at++;
                }
                if (at < line.length() && line.charAt(at) == '"') {
                    current.append("\\".repeat(slashes / 2));
                    if (slashes % 2 == 1) {
                        current.append('"');
                    } else {
                        at--;
                    }
                } else {
                    current.append("\\".repeat(slashes));
                    at--;
                }
                started = true;
            } else if (character == '"') {
                if (quoted && at + 1 < line.length() && line.charAt(at + 1) == '"') {
                    current.append('"');
                    at++;
                } else {
                    quoted = !quoted;
                }
                started = true;
            } else if ((character == ' ' || character == '\t') && !quoted) {
                if (started) {
                    arguments.add(current.toString());
                    current.setLength(0);
                    started = false;
                }
            } else {
                current.append(character);
                started = true;
            }
        }
        if (started) {
            arguments.add(current.toString());
        }
        return arguments;
    }
}
