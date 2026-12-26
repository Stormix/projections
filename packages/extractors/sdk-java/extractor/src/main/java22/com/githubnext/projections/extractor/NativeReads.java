package com.githubnext.projections.extractor;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * Java 22's reads through the operating system's no-follow calls, made with the foreign function API: on Linux and
 * macOS each directory is opened relative to the one before it with {@code openat} and {@code O_NOFOLLOW}
 * ({@link PosixReads}), and on Windows each segment is opened relative to the handle of the directory before it,
 * as itself, refusing a reparse point ({@link WindowsReads}).
 */
final class NativeReads {
    /** This platform's calls, or null where there are none. */
    private static final PosixReads.Flags POSIX = PosixReads.Flags.current();

    /** For tests: what runs after each directory below the root is opened and held. */
    private static volatile Consumer<Path> afterDirectory;

    private NativeReads() {}

    /** For tests: runs {@code hook} after each directory below the root is opened and held, with its path; null for none. */
    static void afterDirectory(Consumer<Path> hook) {
        afterDirectory = hook;
    }

    /** Says that the walk opened and holds {@code directory}, for a test that swaps it mid-walk. */
    static void directoryOpened(Path directory) {
        Consumer<Path> hook = afterDirectory;
        if (hook != null) {
            hook.accept(directory);
        }
    }

    /** Whether this Java, on this platform, reads through the operating system's no-follow calls. */
    static boolean available() {
        return POSIX != null || windows();
    }

    /** The bytes of the regular file {@code segments} names under {@code root}, at most {@code maxBytes}. */
    static byte[] read(Path root, List<String> segments, Path shown, int maxBytes) throws IOException {
        if (POSIX != null) {
            return PosixReads.read(POSIX, root, segments, shown, maxBytes);
        } else if (windows()) {
            return WindowsReads.read(root, segments, shown, maxBytes);
        } else {
            throw new IOException(NoFollow.unavailable());
        }
    }

    /** Whether this is 64-bit Windows, on x64 or Arm. */
    private static boolean windows() {
        String arch = System.getProperty("os.arch", "");
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).startsWith("windows")
                && (arch.equals("amd64") || arch.equals("aarch64"));
    }
}
