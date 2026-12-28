package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.ExtractorInputException;
import com.githubnext.projections.extractor.Request;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Collections;
import java.util.Map;
import java.util.Objects;
import java.util.SortedMap;
import java.util.TreeMap;

/**
 * What a launch runs ({@link SpringLaunch}): the application's project directory, its build, the main class and every
 * property the application starts with, resolved from {@link LaunchOptions} for the revision a run examines
 * ({@link #read}).
 *
 * @param project the application's project directory, on disk, made absolute
 * @param build the project's build: the options', or detected ({@link BuildTool#detect})
 * @param mainClass the main class, or null to find the one {@code @SpringBootApplication} class with a main method
 * @param properties every property the application starts with ({@link LaunchOptions#effectiveProperties}), in
 *     order of name
 */
public record Application(Path project, BuildTool build, String mainClass, Map<String, String> properties) {
    /** The summary of a project directory that has no build a launch runs. */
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
     * @param options the definition's launch inputs ({@link SpringDiOptions#launch} for spring-di's)
     * @return the application, or null
     * @throws ExtractorFailedException an option is invalid, the project isn't a directory, or it has no build
     */
    public static Application read(Request request, LaunchOptions options) {
        String project = LaunchOptions.projectPath(options.project());
        if (options.mainClass() != null) {
            LaunchOptions.mainClassName(options.mainClass());
        }
        LaunchOptions.checkProperties(options.properties(), options.profiles());
        if (!exists(request, project)) {
            return null;
        }
        Path directory;
        try {
            directory = request.resolvePath(project);
        } catch (ExtractorInputException refused) {
            throw Extractor.fail(LaunchOptions.PROJECT, Diagnostic.of(refused.getMessage()));
        }
        if (!Files.isDirectory(directory)) {
            throw Extractor.fail(LaunchOptions.PROJECT, Diagnostic.of("Not a directory").at(project));
        }
        BuildTool build = options.build() != null ? options.build() : BuildTool.detect(directory);
        if (build == null) {
            throw Extractor.fail(NO_BUILD, Diagnostic.of(
                    "The project directory has no build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts or pom.xml"));
        }
        return new Application(directory, build, options.mainClass(), options.effectiveProperties());
    }

    /**
     * Whether the revision has {@code project}, a path relative to the definition's project, resolved by name as
     * {@link Request#resolvePath} resolves it ({@code .} and empty segments dropped, each {@code ..} climbing one
     * directory, and on Windows split at {@code \} too): {@code app/.} and {@code app/../app} are {@code app}. Within the
     * definition's project it is an anchor of the subject ({@link Request#subjectExists}), which the SDKs name without
     * {@code ..}; a project beside it ({@code ../app}) is looked for on disk, within the repository and never through a
     * symlink.
     */
    private static boolean exists(Request request, String project) {
        String anchor = anchor(request, project);
        if (anchor != null) {
            return request.subjectExists(anchor);
        }
        try {
            return Files.exists(request.resolvePath(project, true), LinkOption.NOFOLLOW_LINKS);
        } catch (ExtractorInputException refused) {
            throw Extractor.fail(LaunchOptions.PROJECT, Diagnostic.of(refused.getMessage()));
        }
    }

    /**
     * {@code project} as an anchor in the definition's project ({@code .} for the project itself), or null when it
     * leaves the project or the repository.
     */
    private static String anchor(Request request, String project) {
        String path;
        String base;
        try {
            path = request.repositoryPath(project);
            base = request.repositoryPath(".");
        } catch (ExtractorInputException refused) {
            return null;
        }
        if (path.equals(base)) {
            return ".";
        } else if (base.isEmpty()) {
            return path;
        } else if (path.startsWith(base + "/")) {
            return path.substring(base.length() + 1);
        } else {
            return null;
        }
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
                    LaunchOptions.PROJECT, Diagnostic.of("inputs.project must be the application's project directory"));
        }
        if (mainClass != null) {
            LaunchOptions.mainClassName(mainClass);
        }
        LaunchOptions.checkProperties(properties, null);
    }
}
