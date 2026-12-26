package com.githubnext.projections.extractors.jpa;

/** Why a table exists: an entity's, a join table or an element collection's table. */
public enum Origin {
    /** An entity's table. */
    ENTITY("entity"),
    /** A join table, of a {@code @ManyToMany} or a unidirectional {@code @OneToMany}. */
    JOIN_TABLE("join-table"),
    /** An {@code @ElementCollection}'s collection table. */
    COLLECTION_TABLE("collection-table");

    private final String value;

    Origin(String value) {
        this.value = value;
    }

    /**
     * The origin as the extraction writes it: {@code entity}, {@code join-table} or {@code collection-table}.
     *
     * @return the origin's name
     */
    public String value() {
        return value;
    }
}
