package com.githubnext.projections.extractors.spring;

/**
 * Where a bean comes from: the application's own code, or a library's (Spring's auto-configuration, say)
 * ({@link Container#origin}).
 */
public enum Origin {
    /** Defined by a class in one of the application's packages. */
    APPLICATION("application"),
    /** Defined anywhere else. */
    FRAMEWORK("framework");

    private final String value;

    Origin(String value) {
        this.value = value;
    }

    /**
     * Its name in a registration's {@code origin}.
     *
     * @return {@code application} or {@code framework}
     */
    public String value() {
        return value;
    }
}
