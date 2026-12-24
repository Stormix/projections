package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonParseException;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.GitObjects;
import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

/**
 * The examined revision's own files, as {@link Request#files()} lists them before it filters them: the runner's listing,
 * a commit's tree given as Git objects, a materialized copy walked, or what Git lists in a checkout.
 */
final class RevisionFiles {
    /** The tree entry modes of a file: regular, executable, symlink. */
    private static final Set<String> FILE_MODES = Set.of("100644", "100755", "120000");

    private RevisionFiles() {}

    /** The revision's files the runner listed in {@code file}: a JSON array of paths. */
    static List<String> listed(String file) {
        try {
            if (Json.parse(Files.readAllBytes(Path.of(file))) instanceof JsonArray array
                    && array.stream().allMatch(name -> name instanceof JsonString)) {
                return array.stream().map(name -> ((JsonString) name).value()).toList();
            }
        } catch (IOException | JsonParseException unreadable) {
            // Reported below, as for any other listing that isn't an array of paths.
        }
        throw new IllegalStateException(Words.say(Messages.FILE_LIST_NOT_PATHS, "file", file));
    }

    /** Files and symlinks under {@code directory}, {@code /}-separated, without following symlinked directories. */
    static List<String> walked(Path directory) {
        List<String> names = new ArrayList<>();
        walk(directory, "", names);
        return names;
    }

    private static void walk(Path directory, String prefix, List<String> names) {
        try (Stream<Path> entries = Files.list(directory)) {
            for (Path entry : (Iterable<Path>) entries::iterator) {
                String name = prefix + entry.getFileName();
                if (Files.isDirectory(entry, LinkOption.NOFOLLOW_LINKS)) {
                    walk(entry, name + "/", names);
                } else if (Files.isRegularFile(entry, LinkOption.NOFOLLOW_LINKS) || Files.isSymbolicLink(entry)) {
                    names.add(name);
                }
            }
        } catch (IOException unreadable) {
            throw new UncheckedIOException(unreadable);
        }
    }

    /** What Git lists in the checkout {@code directory}: tracked files that are still there, and untracked ones. */
    static List<String> gitListed(String directory) {
        List<String> names = new ArrayList<>();
        for (String name : gitNames(
                directory, "-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard")) {
            Path path = Path.of(directory, name);
            // A tracked file deleted from the working tree is listed too, and a nested repository as `name/`.
            if (!name.endsWith("/") && (Files.isRegularFile(path) || Files.isSymbolicLink(path))) {
                names.add(name);
            }
        }
        return names;
    }

    /** The files of the commit's tree the runner gave as Git objects: its regular files, executables and symlinks. */
    static List<String> tree(GitObjects git) {
        List<String> names = new ArrayList<>();
        String here = Path.of("").toAbsolutePath().toString();
        for (String entry : gitNames(here, "--git-dir", git.directory(), "ls-tree", "-r", "-z", "--full-tree", git.tree())) {
            int tab = entry.indexOf('\t');
            String[] record = tab < 0 ? new String[0] : entry.substring(0, tab).trim().split(" +");
            if (record.length != 3) {
                throw new IllegalStateException("Invalid Git tree entry");
            }
            // On Windows, only names it can write, as the runner and the other SDKs list them.
            String name = entry.substring(tab + 1);
            boolean writable = !ToolPath.windows() || RepositoryPaths.windowsReason(name) == null;
            if (record[1].equals("blob") && FILE_MODES.contains(record[0]) && writable) {
                names.add(name);
            }
        }
        return names;
    }

    /** The NUL-separated names Git writes for {@code arguments}, run in {@code directory}. */
    private static List<String> gitNames(String directory, String... arguments) {
        List<String> command = new ArrayList<>();
        command.add("git");
        command.addAll(List.of(arguments));
        try {
            Process git = new ProcessBuilder(command)
                    .directory(new File(directory))
                    .redirectError(ProcessBuilder.Redirect.DISCARD)
                    .redirectInput(ProcessBuilder.Redirect.from(new File(nullDevice())))
                    .start();
            byte[] output = git.getInputStream().readAllBytes();
            int exit = git.waitFor();
            if (exit != 0) {
                throw new IllegalStateException("git " + String.join(" ", arguments) + " failed in " + directory);
            }
            String text = new String(output, StandardCharsets.UTF_8);
            return Stream.of(text.split("\0")).filter(name -> !name.isEmpty()).toList();
        } catch (IOException unstarted) {
            throw new UncheckedIOException(unstarted);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted listing the revision's files", interrupted);
        }
    }

    private static String nullDevice() {
        return ToolPath.windows() ? "NUL" : "/dev/null";
    }
}
