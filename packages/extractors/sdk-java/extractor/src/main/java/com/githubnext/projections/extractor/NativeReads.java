package com.githubnext.projections.extractor;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.function.Consumer;

/**
 * Reading a file below a directory without following a link at any component through the operating system's own
 * calls, where the JDK offers no {@link java.nio.file.SecureDirectoryStream}. Java 17 to 21 can't make those calls
 * without a native library, so this class reads nothing; the jar's Java 22 version of it (under
 * {@code META-INF/versions/22}) makes them through the foreign function API.
 */
final class NativeReads {
    private NativeReads() {}

    /** Whether this Java, on this platform, reads through the operating system's no-follow calls. */
    static boolean available() {
        return false;
    }

    /**
     * For tests: what runs after each directory below the root is opened and held, with its path, so a test can swap it
     * mid-walk. Java 17 to 21 open nothing, so it never runs.
     */
    static void afterDirectory(Consumer<Path> hook) {}

    /** The bytes of the regular file {@code segments} names under {@code root}, at most {@code maxBytes}. */
    static byte[] read(Path root, List<String> segments, Path shown, int maxBytes) throws IOException {
        throw new IOException(NoFollow.unavailable());
    }
}
