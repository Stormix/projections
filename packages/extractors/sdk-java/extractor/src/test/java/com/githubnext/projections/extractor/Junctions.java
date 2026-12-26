package com.githubnext.projections.extractor;

import java.io.IOException;
import java.nio.file.Path;

/**
 * Turns a directory into a junction in place, as another process could while a read holds it: Windows' {@code
 * FSCTL_SET_REPARSE_POINT}, which Java 17 to 21 can't call. The tests' Java 22 version of this class does.
 */
final class Junctions {
    private Junctions() {}

    /** Turns the empty {@code directory} into a mount point (a junction) to {@code target}, in place. */
    static void mountPoint(Path directory, Path target) throws IOException {
        throw new IOException("Turning a directory into a junction needs Java 22 on Windows");
    }
}
