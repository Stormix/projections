package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * A parsed source file and its path.
 *
 * @param path its path, relative to the project
 * @param unit what the parser read of it
 */
public record Source(String path, Unit unit) {
    /**
     * A parsed source.
     *
     * @param path its path, relative to the project
     * @param unit what the parser read of it
     */
    public Source {
        Objects.requireNonNull(path, "path");
        Objects.requireNonNull(unit, "unit");
    }
}
