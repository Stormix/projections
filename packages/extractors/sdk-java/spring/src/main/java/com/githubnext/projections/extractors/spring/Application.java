package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.ExtractorInputException;
import com.githubnext.projections.extractor.Request;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.Map;
import java.util.Objects;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * What an extraction runs: the application's project directory, its build, the main class and every property the
 * application starts with, resolved from {@link SpringDiOptions} for the revision a run examines ({@link #read}).
 *
 * @param project the application's project directory, on disk, made absolute
 * @param build the project's build: the options', or detected ({@link BuildTool#detect})
 * @param mainClass the main class, or null to find the one {@code @SpringBootApplication} class with a main method
 * @param properties every property the application starts with ({@link SpringDiOptions#effectiveProperties}), in
 *     order of name
 */
public record Application(Path project, BuildTool build, String mainClass, Map<String, String> properties) {
    /** The summary of a project directory that has no build spring-di runs. */
    private static final String NO_BUILD =
            "No Gradle or Maven build was found in the project directory: set inputs.project to the Spring Boot application's project, or set inputs.build";

    /**
     * The application as given, its properties kept by name.
     *
     * @param project the project directory
     * @param build the build
     * @param mainClass the main class, or null
     * @param properties the properties; null for none
     */
    public Application {
        Objects.requireNonNull(project, "project");
        Objects.requireNonNull(build, "build");
        // Builds run in the project directory and also name it, so a relative path would resolve twice.
        project = project.toAbsolutePath().normalize();
        SortedMap<String, String> named = new TreeMap<>(Models.CODE_POINTS);
        named.putAll(properties == null ? Map.of() : properties);
        properties = Collections.unmodifiableSortedMap(named);
    }

    /**
     * The application {@code options} select in the revision {@code request} examines, checked as their inputs are, or
     * null when the revision doesn't have its project (before it was added), which is recorded as a missing input.
     *
     * @param request the request
     * @param options the definition's inputs
     * @return the application, or null
     * @throws ExtractorFailedException an option is invalid, the project isn't a directory, or it has no build
     */
    public static Application read(Request request, SpringDiOptions options) {
        String project = SpringDiOptions.projectPath(options.project());
        if (options.mainClass() != null) {
            SpringDiOptions.mainClassName(options.mainClass());
        }
        SpringDiOptions.checkProperties(options.properties(), options.profiles());
        if (!request.subjectExists(project)) {
            return null;
        }
        Path directory;
        try {
            directory = request.resolvePath(project);
        } catch (ExtractorInputException refused) {
            throw Extractor.fail(SpringDiOptions.PROJECT, Diagnostic.of(refused.getMessage()));
        }
        if (!Files.isDirectory(directory)) {
            throw Extractor.fail(SpringDiOptions.PROJECT, Diagnostic.of("Not a directory").at(project));
        }
        BuildTool build = options.build() != null ? options.build() : BuildTool.detect(directory);
        if (build == null) {
            throw Extractor.fail(NO_BUILD, Diagnostic.of(
                    "The project directory has no build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts or pom.xml"));
        }
        return new Application(directory, build, options.mainClass(), options.effectiveProperties());
    }

    /**
     * That the application is what {@link #read} resolves: its project a directory, its main class and properties what
     * {@code inputs.mainClass} and {@code inputs.properties} must be.
     *
     * @throws ExtractorFailedException it isn't
     */
    public void check() {
        if (!Files.isDirectory(project)) {
            throw Extractor.fail(
                    SpringDiOptions.PROJECT, Diagnostic.of("inputs.project must be the application's project directory"));
        }
        if (mainClass != null) {
            SpringDiOptions.mainClassName(mainClass);
        }
        SpringDiOptions.checkProperties(properties, null);
    }
}
