package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.schema.LinkFreeCopy;
import java.io.IOException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** The checks {@link Request}'s paths make: the revision's root absolute, and a read within the declared scope. */
final class RequestPaths {
    private RequestPaths() {}

    /** The examined revision's root directory, which must be absolute. */
    static Path revisionRoot(String root) {
        Path path = Path.of(root);
        if (!path.isAbsolute()) {
            throw new IllegalStateException("The extractor request's repository.root must be absolute, not " + root);
        }
        return path.normalize();
    }

    /** The runner's copy of the revision's files with no link in it ({@code repository.linkFree.root}), or null. */
    static Path linkFreeRoot(LinkFreeCopy copy) {
        if (copy == null || copy.root() == null) {
            return null;
        }
        Path path = Path.of(copy.root());
        if (!path.isAbsolute()) {
            throw new IllegalStateException("The extractor request's repository.linkFree.root must be absolute, not " + copy.root());
        }
        return path.normalize();
    }

    /**
     * Refuses {@code normalized}, a path in the revision under {@code root}, when it is or passes a symlink, before the
     * listing is read, so the refusal says why: unless the runner gave a copy with no links in it ({@code copy}), where
     * the file is read whatever the checkout holds now.
     */
    static void refuseLinks(Path root, Path copy, String normalized) throws IOException {
        if (copy == null) {
            RepositoryPaths.resolve(root, normalized, false, false);
        }
    }

    /**
     * The bytes of {@code normalized}, a file of the revision, at most {@code maxBytes}: from the runner's copy with no
     * links in it ({@code copy}) when it gave one, which needs no walk that refuses them, else from under {@code root},
     * never through a link.
     */
    static byte[] read(Path root, Path copy, String normalized, int maxBytes) throws IOException {
        if (copy != null) {
            return RepositoryPaths.readCopied(copy, normalized, maxBytes);
        }
        return RepositoryPaths.readBeneath(root, normalized, maxBytes);
    }

    /**
     * The repository-relative path {@code normalized} ({@code relative}, as the extractor gave it), when the extractor
     * may read it: within {@code scope}, when the definition declares one.
     */
    static String inScope(String normalized, String relative, List<String> scope) throws ExtractorInputException {
        if (scope == null) {
            return normalized;
        }
        List<String> paths = new ArrayList<>();
        for (String entry : scope) {
            paths.add(RepositoryPaths.normalize(entry));
        }
        if (paths.stream().noneMatch(path -> normalized.equals(path) || normalized.startsWith(path + "/"))) {
            throw new ExtractorInputException("The extractor read " + normalized + ", outside its declared scope ("
                    + String.join(", ", paths) + "); declare it in the definition's scope", relative);
        }
        return normalized;
    }
}
