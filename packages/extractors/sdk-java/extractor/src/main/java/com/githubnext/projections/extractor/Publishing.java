package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.schema.ResultFile;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;

/**
 * Publishing the extractor's one document, the extraction or a failure report
 * (.decisions/0070-extractor-result-file.md): to the file the request names in {@code result}, written beside it and
 * renamed to it once, so nothing else the process prints can mix with it; else to stdout, as the runner reads it from
 * an extractor that doesn't publish one.
 */
final class Publishing {
    private Publishing() {}

    /** The request's {@code result}, when it names a file the SDK can publish to; else null. */
    static ResultFile target(Request request) {
        if (request == null) {
            return null;
        }
        ResultFile result;
        try {
            result = request.message().result();
        } catch (RuntimeException notAResult) {
            return null;
        }
        if (result == null || result.file() == null || result.maxBytes() == null || result.maxBytes() < 1) {
            return null;
        }
        return Path.of(result.file()).isAbsolute() ? result : null;
    }

    /**
     * Publishes {@code document}, whole: to {@code target}'s file, written to {@code <file>.tmp} (which must not
     * exist), closed, then renamed to it; else to {@code stdout}.
     */
    static void publish(ResultFile target, byte[] document, OutputStream stdout) {
        try {
            if (target == null) {
                stdout.write(document);
                stdout.flush();
                return;
            }
            Path file = Path.of(target.file());
            Path temporary = Path.of(target.file() + ".tmp");
            // Readable by anyone who reaches it, which the private directory the runner puts it in limits to the runner,
            // whose user a container engine may map the extractor's away from (rootless Podman's does).
            if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
                Files.createFile(temporary);
                // Its mode as said, whatever the umask took from it.
                Files.setPosixFilePermissions(temporary, PosixFilePermissions.fromString("rw-r--r--"));
                Files.write(temporary, document, StandardOpenOption.WRITE);
            } else {
                Files.write(temporary, document, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
            }
            Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException unwritable) {
            throw new UncheckedIOException(unwritable);
        }
    }
}
