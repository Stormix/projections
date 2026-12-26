package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.schema.GitObjects;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.lang.ref.Cleaner;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Stream;

/**
 * The examined commit read from Git's object store, with nothing on disk ({@code repository.mode} {@code git-objects}):
 * its tree listed with {@code git ls-tree} when opened, and its blobs read on demand through one
 * {@code git cat-file --batch}, as the Rust SDK reads them ({@code packages/extractors/sdk/src/source.rs}). Git runs as
 * the runner runs it: no system or global configuration, hooks, pager, filesystem monitor, replacement objects,
 * optional locks, prompts or fetching of missing objects, and arguments as a list, never through a shell.
 */
final class GitTree {
    /** The tree entry modes of a file: regular, executable, symlink. A submodule's gitlink isn't one. */
    private static final Set<String> FILE_MODES = Set.of("100644", "100755", "120000");

    /** A symbolic link's mode: listed, as Git lists it, but never read. */
    private static final String SYMLINK = "120000";

    /** The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more). */
    private static final int OBJECT_ID_DIGITS = 40;

    /** How much of a blob too large to read is dropped at a time. */
    private static final int SKIP_CHUNK_BYTES = 64 * 1024;

    /** Ends each {@code git cat-file --batch} once its reader is unreachable: its input closes, and it exits. */
    private static final Cleaner CLEANER = Cleaner.create();

    private final String directory;
    private final String tree;
    /** Each file of the tree, by its repository-relative path: its mode and blob. */
    private final Map<String, Entry> entries;
    /** The running {@code git cat-file --batch}, started by the first read; guarded by {@code this}. */
    private Batch batch;

    /** A file of the tree: its mode and its blob's ID. */
    private record Entry(String mode, String blob) {}

    /** A running {@code git cat-file --batch}: what it reads blob IDs from, and what it writes them to. */
    private record Batch(Process process, OutputStream input, InputStream output) {}

    /** A request's tree, opened when first asked for, whichever thread asks first. */
    static final class Opening {
        private GitTree opened;

        /** The tree {@code git} names, listed the first time. */
        synchronized GitTree of(GitObjects git) {
            if (opened == null) {
                opened = open(git.directory(), git.tree());
            }
            return opened;
        }
    }

    private GitTree(String directory, String tree, Map<String, Entry> entries) {
        this.directory = directory;
        this.tree = tree;
        this.entries = entries;
    }

    /** The tree {@code tree} in the Git directory {@code directory}, listed now. */
    static GitTree open(String directory, String tree) {
        if (tree == null || tree.length() < OBJECT_ID_DIGITS || !tree.chars().allMatch(GitTree::hexadecimal)) {
            throw new IllegalStateException("repository.git.tree must be a Git object ID");
        }
        if (directory == null || directory.isEmpty()) {
            throw new IllegalStateException("A git-objects request names no repository.git.directory");
        }
        Map<String, Entry> entries = new TreeMap<>();
        for (String line : listing(directory, tree)) {
            int tab = line.indexOf('\t');
            String[] record = tab < 0 ? new String[0] : line.substring(0, tab).trim().split(" +");
            if (record.length != 3) {
                throw new IllegalStateException("Invalid Git tree entry");
            }
            // On Windows, only names it can write, as the runner and the other SDKs list them.
            String name = line.substring(tab + 1);
            boolean writable = !ToolPath.windows() || RepositoryPaths.windowsReason(name) == null;
            if (record[1].equals("blob") && FILE_MODES.contains(record[0]) && writable) {
                entries.put(name, new Entry(record[0], record[2]));
            }
        }
        return new GitTree(directory, tree, Collections.unmodifiableMap(entries));
    }

    /** The tree's files, repository-relative, in the order Git lists them. */
    List<String> files() {
        return List.copyOf(entries.keySet());
    }

    /**
     * The bytes of the regular file {@code relative} (repository-relative), at most {@code maxBytes}; a symbolic link
     * is refused, as reads never follow one.
     */
    byte[] read(String relative, int maxBytes) throws IOException {
        Entry entry = entries.get(relative);
        if (entry == null) {
            throw new IOException("Cannot open extractor input " + relative);
        }
        if (entry.mode().equals(SYMLINK)) {
            throw new IOException("Not a regular file: " + relative);
        }
        try {
            return blob(entry.blob(), maxBytes);
        } catch (IOException unread) {
            throw new IOException("Cannot read extractor input " + relative + ": " + unread.getMessage(), unread);
        }
    }

    /**
     * The blob {@code blob}, from the {@code git cat-file --batch} this reader keeps running: one read at a time, so
     * reads from several threads never interleave on its one stream.
     */
    private synchronized byte[] blob(String blob, int maxBytes) throws IOException {
        Batch running = started();
        running.input().write((blob + "\n").getBytes(StandardCharsets.US_ASCII));
        running.input().flush();
        String[] header = line(running.output()).trim().split(" +");
        if (header.length != 3 || !header[0].equals(blob) || !header[1].equals("blob")) {
            throw new IOException("Git object " + blob + " is missing from the tree " + tree);
        }
        long size;
        try {
            size = Long.parseLong(header[2]);
        } catch (NumberFormatException unsized) {
            throw new IOException("Git object " + blob + " is missing from the tree " + tree, unsized);
        }
        if (size > maxBytes) {
            // Consumed, so the next read stays in step.
            skip(running.output(), size + 1);
            throw new IOException("exceeds " + maxBytes + " bytes");
        }
        byte[] data = running.output().readNBytes((int) size + 1);
        if (data.length != size + 1 || data[(int) size] != '\n') {
            throw new IOException("Truncated Git object " + blob);
        }
        return java.util.Arrays.copyOf(data, (int) size);
    }

    /** The {@code git cat-file --batch} that reads blob IDs from its standard input, started when first needed. */
    private Batch started() throws IOException {
        if (batch == null) {
            Process process;
            try {
                process = git(directory, "cat-file", "--batch").redirectError(ProcessBuilder.Redirect.DISCARD).start();
            } catch (IOException unstarted) {
                throw new IOException("Could not start git, which reading the revision needs", unstarted);
            }
            OutputStream input = process.getOutputStream();
            batch = new Batch(process, input, new BufferedInputStream(process.getInputStream()));
            CLEANER.register(this, () -> {
                try {
                    input.close();
                } catch (IOException ignored) {
                    // Git ends on its own once nothing writes to it; there's nothing more to do.
                }
                process.destroy();
            });
        }
        return batch;
    }

    /** One line of {@code output}, without its line feed: a {@code git cat-file --batch} header. */
    private static String line(InputStream output) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        for (int read = output.read(); read != '\n'; read = output.read()) {
            if (read < 0) {
                break;
            }
            line.write(read);
        }
        return line.toString(StandardCharsets.UTF_8);
    }

    /** Reads and drops {@code count} bytes of {@code output}. */
    private static void skip(InputStream output, long count) throws IOException {
        byte[] chunk = new byte[SKIP_CHUNK_BYTES];
        for (long left = count; left > 0; ) {
            int read = output.read(chunk, 0, (int) Math.min(left, chunk.length));
            if (read < 0) {
                return;
            }
            left -= read;
        }
    }

    /** The NUL-separated entries {@code git ls-tree} lists for the whole of {@code tree}. */
    private static List<String> listing(String directory, String tree) {
        String here = Path.of("").toAbsolutePath().toString();
        ProcessBuilder command = git(directory, "ls-tree", "-r", "-z", "--full-tree", tree)
                .directory(new File(here))
                .redirectError(ProcessBuilder.Redirect.DISCARD)
                .redirectInput(ProcessBuilder.Redirect.from(new File(ToolPath.windows() ? "NUL" : "/dev/null")));
        try {
            Process git = command.start();
            byte[] output = git.getInputStream().readAllBytes();
            int exit = git.waitFor();
            if (exit != 0) {
                throw new IllegalStateException(
                        "git --git-dir " + directory + " ls-tree -r -z --full-tree " + tree + " failed in " + here);
            }
            return Stream.of(utf8(output).split("\0")).filter(line -> !line.isEmpty()).toList();
        } catch (IOException unstarted) {
            throw new UncheckedIOException(unstarted);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted listing the revision's files", interrupted);
        }
    }

    /**
     * {@code listing} decoded strictly, as the Rust and Python SDKs decode it: a name that isn't UTF-8 would otherwise
     * decode as another file's name and read that file's bytes.
     */
    private static String utf8(byte[] listing) {
        try {
            return StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(listing))
                    .toString();
        } catch (CharacterCodingException notUtf8) {
            throw new IllegalStateException("Git tree paths are not UTF-8", notUtf8);
        }
    }

    /** Git running {@code arguments} on the Git directory {@code directory}, configured as the runner configures it. */
    private static ProcessBuilder git(String directory, String... arguments) {
        List<String> command = new ArrayList<>(List.of(
                "git", "--git-dir", directory, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"));
        command.addAll(List.of(arguments));
        ProcessBuilder builder = new ProcessBuilder(command);
        Map<String, String> environment = builder.environment();
        environment.put("GIT_CONFIG_NOSYSTEM", "1");
        environment.put("GIT_CONFIG_GLOBAL", ToolPath.windows() ? "NUL" : "/dev/null");
        environment.put("GIT_NO_REPLACE_OBJECTS", "1");
        environment.put("GIT_OPTIONAL_LOCKS", "0");
        environment.put("GIT_TERMINAL_PROMPT", "0");
        environment.put("GIT_NO_LAZY_FETCH", "1");
        return builder;
    }

    private static boolean hexadecimal(int character) {
        return (character >= '0' && character <= '9') || (character >= 'a' && character <= 'f')
                || (character >= 'A' && character <= 'F');
    }
}
