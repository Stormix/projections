package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * An {@code import}.
 *
 * @param path the imported name: {@code jakarta.persistence.Entity}, or the package of {@code jakarta.persistence.*}
 * @param wildcard whether it imports every name of a package ({@code .*})
 * @param alias Kotlin's {@code import … as Alias}; null for none
 */
public record Import(String path, boolean wildcard, String alias) {
    /**
     * An import.
     *
     * @param path the imported name
     * @param wildcard whether it imports every name of a package
     * @param alias Kotlin's alias, or null
     */
    public Import {
        Objects.requireNonNull(path, "path");
    }

    /**
     * The simple name it brings in, when it isn't a wildcard: its alias, else its last segment.
     *
     * @return the name
     */
    String simpleName() {
        return alias != null ? alias : path.substring(path.lastIndexOf('.') + 1);
    }
}
