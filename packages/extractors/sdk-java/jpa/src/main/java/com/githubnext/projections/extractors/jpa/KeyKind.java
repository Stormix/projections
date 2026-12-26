package com.githubnext.projections.extractors.jpa;

/** What a key is: the primary key, a unique constraint or an index. */
public enum KeyKind {
    /** The table's primary key. */
    PRIMARY("primary-key"),
    /** A unique constraint, or a unique index. */
    UNIQUE("unique"),
    /** An index that isn't unique. */
    INDEX("index");

    private final String value;

    KeyKind(String value) {
        this.value = value;
    }

    /**
     * The kind as the extraction writes it: {@code primary-key}, {@code unique} or {@code index}.
     *
     * @return the kind's name
     */
    public String value() {
        return value;
    }
}
