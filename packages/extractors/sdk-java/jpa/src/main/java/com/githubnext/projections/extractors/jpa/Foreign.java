package com.githubnext.projections.extractors.jpa;

import java.util.List;
import java.util.Objects;

/**
 * A foreign key: its columns, and the columns of the table they reference.
 *
 * @param columns the columns, in order
 * @param target the table they reference
 * @param references the referenced columns, one for each column
 * @param name the constraint's declared name, or null
 * @param onDelete Hibernate's {@code @OnDelete} action, or null
 * @param span where it is declared
 */
public record Foreign(
        List<String> columns, TableKey target, List<String> references, String name, String onDelete, Span span) {
    /**
     * A foreign key, its lists copied.
     *
     * @param columns the columns, in order
     * @param target the table they reference
     * @param references the referenced columns
     * @param name the constraint's declared name, or null
     * @param onDelete Hibernate's {@code @OnDelete} action, or null
     * @param span where it is declared
     */
    public Foreign {
        columns = List.copyOf(columns);
        Objects.requireNonNull(target, "target");
        references = List.copyOf(references);
    }
}
