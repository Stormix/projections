package com.githubnext.projections.extractors.spring;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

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
     * The build of the project in {@code project}: Gradle when it has a Gradle build or settings file, else Maven when
     * it has a {@code pom.xml}.
     *
     * @param project the project's directory
     * @return the build, or null when it has neither
     */
    public static BuildTool detect(Path project) {
        for (String name : List.of("build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts")) {
            if (Files.isRegularFile(project.resolve(name))) {
                return GRADLE;
            }
        }
        return Files.isRegularFile(project.resolve("pom.xml")) ? MAVEN : null;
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
