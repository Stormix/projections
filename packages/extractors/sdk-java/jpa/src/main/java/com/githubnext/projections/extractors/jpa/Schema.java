package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * The physical schema a mapping produces: tables with their columns, keys and foreign keys, the enums columns store,
 * and
 * what the mapping names but the scanned sources don't resolve. A stage after the schema stage may change it.
 */
public final class Schema {
    private final List<Table> tables = new ArrayList<>();
    private final SortedMap<String, Enumeration> enums = new TreeMap<>(Text.CODE_POINTS);
    private final List<String> unresolved = new ArrayList<>();

    /** An empty schema. */
    public Schema() {}

    /**
     * Its tables, in the order they were mapped.
     *
     * @return the tables, the schema's own list
     */
    public List<Table> tables() {
        return tables;
    }

    /**
     * The enums columns store, by qualified name in order of code point.
     *
     * @return the enums, the schema's own map
     */
    public SortedMap<String, Enumeration> enums() {
        return enums;
    }

    /**
     * What the mapping names but the scanned sources don't resolve, in words, in the order it was found.
     *
     * @return the messages, the schema's own list
     */
    public List<String> unresolved() {
        return unresolved;
    }

    /**
     * The table {@code key}.
     *
     * @param key the table's identity
     * @return the table, or null
     */
    public Table table(TableKey key) {
        for (Table table : tables) {
            if (table.key().equals(key)) {
                return table;
            }
        }
        return null;
    }

    /**
     * The table {@code key}, created with {@code origin} and {@code span} when it doesn't exist yet.
     *
     * @param key the table's identity
     * @param origin why it exists, if it's created
     * @param span where it is declared, if it's created
     * @return the table
     */
    public Table ensure(TableKey key, Origin origin, Span span) {
        Table table = table(key);
        if (table == null) {
            table = new Table(key, origin, span);
            tables.add(table);
        }
        return table;
    }
}
