package com.githubnext.projections.extractor;

import java.io.IOException;

/**
 * A path of the examined revision that an extractor may not read, saying why: it leaves the repository, traverses a
 * symlink, has a parent that isn't a directory, can't be accessed, or isn't one of the revision's files.
 */
public final class ExtractorInputException extends IOException {
    private static final long serialVersionUID = 1L;

    /** The path refused, as the extractor gave it. */
    private final String path;

    /**
     * The input {@code path} refused, saying why.
     *
     * @param message why
     * @param path the path, as the extractor gave it
     */
    public ExtractorInputException(String message, String path) {
        this(message, path, null);
    }

    /**
     * The input {@code path} refused, saying why, because of {@code cause}.
     *
     * @param message why
     * @param path the path, as the extractor gave it
     * @param cause what failed; null when nothing did
     */
    public ExtractorInputException(String message, String path, Throwable cause) {
        super(message, cause);
        this.path = path;
    }

    /**
     * The path refused, as the extractor gave it.
     *
     * @return the path
     */
    public String path() {
        return path;
    }
}
