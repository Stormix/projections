package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * A table's identity: its namespace (its schema, qualified by its catalog) and its name.
 *
 * @param namespace the namespace, or null for none
 * @param name the table's physical name
 */
public record TableKey(String namespace, String name) {
    /**
     * A table's identity.
     *
     * @param namespace the namespace, or null for none
     * @param name the table's physical name
     */
    public TableKey {
        Objects.requireNonNull(name, "name");
    }
}
