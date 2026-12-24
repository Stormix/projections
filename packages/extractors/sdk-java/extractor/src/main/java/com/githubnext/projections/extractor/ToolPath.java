package com.githubnext.projections.extractor;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Finding a tool named without a path as the tool's own environment would, as the other SDKs do: on its {@code PATH}
 * (with its {@code PATHEXT} on Windows), never this process's, which {@link ProcessBuilder} would search.
 */
final class ToolPath {
    /** What Windows tries after a name without an extension when {@code PATHEXT} doesn't say. */
    private static final String WINDOWS_EXTENSIONS = ".COM;.EXE;.BAT;.CMD";

    private ToolPath() {}

    /** Whether this process runs on Windows. */
    static boolean windows() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).startsWith("windows");
    }

    /**
     * The program {@code tool} names: {@code tool} itself when it has a path; else the first program of that name in a
     * directory on {@code environment}'s {@code PATH}, as an absolute path, or null when there's none or no
     * {@code PATH} (which this process's would stand in for), as Go's SDK finds it. A relative {@code PATH} entry is
     * relative to {@code directory}, where the tool runs.
     */
    static String resolved(String tool, Map<String, String> environment, Path directory) {
        if (tool.indexOf('/') >= 0 || tool.indexOf(File.separatorChar) >= 0) {
            return tool;
        }
        String path = variable(environment, "PATH");
        if (path == null) {
            return null;
        }
        Path base = directory.toAbsolutePath();
        for (String entry : path.split(File.pathSeparator)) {
            if (entry.isEmpty()) {
                continue;
            }
            for (String candidate : candidates(entry, tool, environment)) {
                try {
                    Path file = base.resolve(candidate);
                    if (Files.isRegularFile(file) && (windows() || Files.isExecutable(file))) {
                        return file.toString();
                    }
                } catch (InvalidPathException notAPath) {
                    // A PATH entry that names no path holds no program.
                }
            }
        }
        return null;
    }

    /** {@code environment}'s variable {@code name}, in any case on Windows, as Windows reads names. */
    private static String variable(Map<String, String> environment, String name) {
        for (Map.Entry<String, String> variable : environment.entrySet()) {
            boolean same = windows() ? variable.getKey().equalsIgnoreCase(name) : variable.getKey().equals(name);
            if (same) {
                return variable.getValue();
            }
        }
        return null;
    }

    /** The files {@code tool} in {@code directory} may be: on Windows, without an extension, it with each of PATHEXT's. */
    private static List<String> candidates(String directory, String tool, Map<String, String> environment) {
        String path = directory + File.separator + tool;
        List<String> candidates = new ArrayList<>();
        if (!windows() || tool.contains(".")) {
            candidates.add(path);
            return candidates;
        }
        String given = variable(environment, "PATHEXT");
        String extensions = given == null || given.isEmpty() ? WINDOWS_EXTENSIONS : given;
        for (String extension : extensions.split(";")) {
            if (!extension.isEmpty()) {
                candidates.add(path + extension);
            }
        }
        return candidates;
    }
}
