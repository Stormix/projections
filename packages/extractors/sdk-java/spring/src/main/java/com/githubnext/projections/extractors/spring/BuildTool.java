package com.githubnext.projections.extractors.spring;

/** The build that builds the application's project ({@code inputs.build}). */
public enum BuildTool {
    /** Gradle: {@code gradlew}, else {@code gradle}. */
    GRADLE("gradle"),
    /** Maven: {@code mvnw}, else {@code mvn}. */
    MAVEN("maven");

    private final String value;

    BuildTool(String value) {
        this.value = value;
    }

    /**
     * Its name in {@code inputs.build}.
     *
     * @return {@code gradle} or {@code maven}
     */
    public String value() {
        return value;
    }
}
