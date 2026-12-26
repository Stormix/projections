package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/** A table: its identity, why it exists, and its columns, keys and foreign keys, which a stage may change. */
public final class Table {
    private final TableKey key;
    private final Origin origin;
    private final List<Column> columns = new ArrayList<>();
    private final List<Key> keys = new ArrayList<>();
    private final List<Foreign> foreign = new ArrayList<>();
    private final Span span;

    /**
     * A table without columns or keys.
     *
     * @param key its identity
     * @param origin why it exists
     * @param span where it is declared
     */
    public Table(TableKey key, Origin origin, Span span) {
        this.key = Objects.requireNonNull(key, "key");
        this.origin = Objects.requireNonNull(origin, "origin");
        this.span = Objects.requireNonNull(span, "span");
    }

    /**
     * Its identity: its namespace and name.
     *
     * @return the key
     */
    public TableKey key() {
        return key;
    }

    /**
     * Why it exists.
     *
     * @return its origin
     */
    public Origin origin() {
        return origin;
    }

    /**
     * Its columns, in the order they were mapped.
     *
     * @return the columns, the table's own list
     */
    public List<Column> columns() {
        return columns;
    }

    /**
     * Its primary key, unique constraints and indexes.
     *
     * @return the keys, the table's own list
     */
    public List<Key> keys() {
        return keys;
    }

    /**
     * Its foreign keys.
     *
     * @return the foreign keys, the table's own list
     */
    public List<Foreign> foreign() {
        return foreign;
    }

    /**
     * Where it is declared.
     *
     * @return the span
     */
    public Span span() {
        return span;
    }

    /**
     * Its column named {@code name}.
     *
     * @param name the column's physical name
     * @return the column, or null
     */
    public Column column(String name) {
        for (Column column : columns) {
            if (column.name().equals(name)) {
                return column;
            }
        }
        return null;
    }

    /**
     * Adds {@code column}, unless one of its name is there already: two attributes may map one column (a foreign key's,
     * read-only beside its relationship).
     *
     * @param column the column
     */
    public void add(Column column) {
        if (column(column.name()) == null) {
            columns.add(column);
        }
    }

    /**
     * Adds {@code key}, unless one of its kind, columns and name is there already.
     *
     * @param key the key
     */
    public void addKey(Key key) {
        for (Key other : keys) {
            boolean same = other.kind() == key.kind() && other.columns().equals(key.columns());
            if (same && Objects.equals(other.name(), key.name())) {
                return;
            }
        }
        keys.add(key);
    }
}
