package com.githubnext.projections.extractors.spring;

/** Which beans the extraction keeps ({@code inputs.include}). */
public enum Include {
    /** Beans defined in the application's packages, plus the beans they inject. */
    APPLICATION("application"),
    /** Every bean, including Spring's infrastructure. */
    ALL("all");

    private final String value;

    Include(String value) {
        this.value = value;
    }

    /**
     * Its name in {@code inputs.include} and in the extraction's metadata.
     *
     * @return {@code application} or {@code all}
     */
    public String value() {
        return value;
    }
}
