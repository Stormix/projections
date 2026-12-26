package com.githubnext.projections.extractors.jpa;

import java.util.List;
import java.util.Objects;

/**
 * A table's key: its primary key, a unique constraint or an index.
 *
 * @param kind what it is
 * @param name its declared name, or null
 * @param columns its columns' physical names, in order
 * @param orders each column's declared order, {@code asc} or {@code desc}, when any declares one; else null
 * @param index whether it was declared as a unique {@code @Index} rather than a unique constraint
 * @param span where it is declared
 */
public record Key(KeyKind kind, String name, List<String> columns, List<String> orders, boolean index, Span span) {
    /**
     * A key, its lists copied.
     *
     * @param kind what it is
     * @param name its declared name, or null
     * @param columns its columns' physical names, in order
     * @param orders each column's declared order, or null
     * @param index whether it was declared as a unique {@code @Index}
     * @param span where it is declared
     */
    public Key {
        Objects.requireNonNull(kind, "kind");
        columns = List.copyOf(columns);
        orders = orders == null ? null : List.copyOf(orders);
    }
}
