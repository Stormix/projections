package com.githubnext.projections.extractor;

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
