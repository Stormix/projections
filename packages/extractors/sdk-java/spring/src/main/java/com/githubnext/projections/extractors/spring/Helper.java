package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.ToolException;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

/**
 * The helper: first-party Java source, shipped in this library as resources and compiled at extraction time with the
 * repository's own JDK against the application's own runtime classpath, which the project's Gradle or Maven build
 * reports. It runs the application's main method and writes the bean model its bean factory composed. No Spring (or any
 * other library) is bundled.
 */
final class Helper {
    /** The helper's sources, relative to its directory, {@link #RESOURCES}. */
    static final List<String> SOURCES = List.of(
            "projections/spring/Extractor.java",
            "projections/spring/Constants.java",
            "projections/spring/MissingService.java",
            "projections/spring/MissingSchema.java",
            "projections/spring/DataSourceUrls.java",
            "projections/spring/MainClass.java",
            "projections/spring/Composition.java",
            "projections/spring/BootReports.java",
            "projections/spring/ClasspathNames.java",
            "projections/spring/Registration.java",
            "projections/spring/DefinitionFacts.java",
            "projections/spring/Annotations.java",
            "projections/spring/Injections.java",
            "projections/spring/InjectionPoints.java",
            "projections/spring/DependencyPoints.java",
            "projections/spring/BeanTypes.java",
            "projections/spring/RecordingBeanFactory.java",
            "projections/spring/Json.java");

    /** Where the helper's sources are among this library's resources, relative to its package. */
    static final String RESOURCES = "helper/";

    /** The Java release the helper is compiled for: Spring Boot 3's baseline. */
    private static final String RELEASE = "17";

    /** The summary of a JDK that can't be run. */
    private static final String JDK_MISSING =
            "The repository's JDK can't be run: set JAVA_HOME, or put java and javac (17 or newer) on PATH, as the project's own build does";

    private static final String JDK =
            "spring-di requires the repository's JDK (17 or newer, with javac): set JAVA_HOME or put java and javac on PATH, as the project's own build does";

    /**
     * The summary of a failure the helper diagnosed: its diagnosis, with what to do, is the failure's first error, which
     * the run's log shows and shared diagnostics leave out, since it quotes the application's exceptions.
     */
    private static final String HELPER_FAILED =
            "spring-di couldn't start the application's context; its diagnosis, with what to do, is in the run's log";

    /** The variables the build and the helper run with, beside the definition's grants: the JDK and Gradle's home. */
    private static final List<String> FORWARDED = List.of("JAVA_HOME", "GRADLE_USER_HOME");

    private Helper() {}

    /** The bean model of {@code application}, as {@link SpringDi#analyze} reads it. */
    static BeanModel analyze(Request request, Application application) throws IOException {
        request.requireTrust();
        application.check();
        Path root = repositoryRoot(request);
        Path project = application.project();
        Map<String, String> environment = new TreeMap<>(request.toolEnvironment(FORWARDED));
        environment.keySet().retainAll(FORWARDED);
        String java = Toolchain.jdkTool(environment.get("JAVA_HOME"), "java", ToolErrors.EXECUTABLE_SUFFIX);
        String javac = Toolchain.jdkTool(environment.get("JAVA_HOME"), "javac", ToolErrors.EXECUTABLE_SUFFIX);
        for (String source : SOURCES) {
            if (Helper.class.getResource(RESOURCES + source) == null) {
                throw Extractor.fail(
                        "This Projections distribution is missing the Spring helper's sources: install a complete distribution",
                        Diagnostic.of("This Projections distribution is missing the Spring helper source " + RESOURCES + source));
            }
        }
        Path scratch = scratch();
        try {
            Toolchain.Classpath built = application.build() == BuildTool.GRADLE
                    ? Toolchain.gradle(root, project, request, scratch, environment)
                    : Toolchain.maven(root, project, request, scratch, environment);
            if (built.runtime().isEmpty()) {
                throw Extractor.fail(
                        "The build reported an empty runtime classpath: set inputs.project to the Spring Boot application's project",
                        Diagnostic.of("The build reported an empty runtime classpath"));
            }
            Path output = Files.createDirectory(scratch.resolve("helper"));
            compile(request, javac, project, scratch, output, built.runtime(), environment);
            String state = run(request, java, project, scratch, output, built, application, environment);
            return model(state);
        } finally {
            remove(scratch);
        }
    }

    /**
     * The examined revision's repository root, made absolute and normalized: the boundary of the search for a build
     * wrapper ({@link Toolchain#launcher}), which may sit above the definition's project ({@code repository.project}).
     */
    static Path repositoryRoot(Request request) {
        return Path.of(request.repositoryRoot()).toAbsolutePath().normalize();
    }

    /** Compiles the helper into {@code output}, against the application's own Spring ({@code classpath}). */
    private static void compile(
            Request request,
            String javac,
            Path project,
            Path scratch,
            Path output,
            List<Path> classpath,
            Map<String, String> environment)
            throws IOException {
        List<String> arguments = new ArrayList<>(List.of(
                "-d", output.toString(), "--release", RELEASE, "-proc:none", "-encoding", "UTF-8", "-cp",
                Toolchain.joined(classpath)));
        arguments.addAll(Toolchain.QUIET_JAVAC);
        for (Path source : sources(scratch.resolve("sources"))) {
            arguments.add(source.toString());
        }
        Path compile = scratch.resolve("javac.args");
        Files.writeString(compile, Toolchain.argumentFile(arguments), StandardCharsets.UTF_8);
        try {
            request.run(Toolchain.command(javac, List.of("@" + compile), project, environment));
        } catch (ToolException error) {
            String said = ToolErrors.unavailable(error, javac, JDK);
            if (said.contains("SpringApplicationHook")) {
                throw ToolErrors.failing(
                        "spring-di requires Spring Boot 3.0 or newer, which the application's runtime classpath doesn't have: upgrade the application to Spring Boot 3",
                        "spring-di requires Spring Boot 3.0 or newer on the application's runtime classpath: " + said);
            }
            String summary = ToolErrors.missing(error)
                    ? JDK_MISSING
                    : "The Spring helper doesn't compile against the application's runtime classpath: use a JDK 17 or newer, as the project's own build does";
            throw ToolErrors.failing(summary, "Cannot compile the Spring helper against the application's runtime classpath: " + said);
        }
    }

    /** Runs the helper, compiled into {@code output}: the bean model it writes. */
    private static String run(
            Request request,
            String java,
            Path project,
            Path scratch,
            Path output,
            Toolchain.Classpath built,
            Application application,
            Map<String, String> environment)
            throws IOException {
        List<Path> runtime = new ArrayList<>();
        runtime.add(output);
        runtime.addAll(built.runtime());
        List<String> arguments = new ArrayList<>(List.of(
                "-Dfile.encoding=UTF-8", "-Djava.awt.headless=true", "-cp", Toolchain.joined(runtime),
                "projections.spring.Extractor"));
        for (Path directory : built.classes()) {
            arguments.add("--classes");
            arguments.add(directory.toString());
        }
        if (application.mainClass() != null) {
            arguments.add("--main-class");
            arguments.add(application.mainClass());
        }
        Path properties = scratch.resolve("properties.txt");
        Files.writeString(properties, lines(application.properties()), StandardCharsets.UTF_8);
        arguments.add("--properties");
        arguments.add(properties.toString());
        // The defaults, so the helper's diagnoses say which ones the definition overrode.
        Path defaults = scratch.resolve("without-services.txt");
        Files.writeString(defaults, lines(SpringDiOptions.WITHOUT_SERVICES), StandardCharsets.UTF_8);
        arguments.add("--without-services");
        arguments.add(defaults.toString());
        Path launch = scratch.resolve("java.args");
        Files.writeString(launch, Toolchain.argumentFile(arguments), StandardCharsets.UTF_8);
        try {
            return request.run(Toolchain.command(java, List.of("@" + launch), project, environment)
                            .purpose("Starting the application's Spring context"))
                    .stdout();
        } catch (ToolException error) {
            String diagnosis = ToolErrors.diagnosis(error);
            if (diagnosis != null) {
                throw Extractor.fail(HELPER_FAILED, Diagnostic.of(diagnosis));
            }
            String summary = ToolErrors.missing(error)
                    ? JDK_MISSING
                    : "The Spring helper failed before it could diagnose the application: the run's log says how";
            throw ToolErrors.failing(summary, ToolErrors.unavailable(error, java, JDK));
        }
    }

    /** The bean model the helper wrote, {@code state}, checked against this library's. */
    private static BeanModel model(String state) {
        JsonValue model;
        try {
            model = Json.parse(state);
        } catch (IllegalArgumentException invalid) {
            throw new IllegalStateException("The Spring helper did not produce valid JSON", invalid);
        }
        try {
            return ModelCheck.checked(model);
        } catch (IllegalArgumentException mismatched) {
            throw new IllegalStateException("The Spring helper's bean model doesn't match this library's", mismatched);
        }
    }

    /** {@code name=value} lines of {@code pairs}, in their order. */
    static String lines(Map<String, String> pairs) {
        StringBuilder lines = new StringBuilder();
        pairs.forEach((name, value) -> lines.append(name).append('=').append(value).append('\n'));
        return lines.toString();
    }

    /** The helper's sources, written from this library's resources into {@code directory}. */
    private static List<Path> sources(Path directory) throws IOException {
        List<Path> written = new ArrayList<>();
        for (String source : SOURCES) {
            Path file = directory.resolve(source);
            Files.createDirectories(file.getParent());
            try (InputStream resource = Helper.class.getResourceAsStream(RESOURCES + source)) {
                Files.copy(resource, file);
            }
            written.add(file);
        }
        return written;
    }

    /**
     * A new directory in the temporary directory (see {@link #temporaryDirectory}), outside the examined revision, where
     * only its owner can enter on a POSIX system: build output there never shows in the user's checkout.
     */
    private static Path scratch() throws IOException {
        Path temporary = temporaryDirectory(System.getenv(), ToolErrors.WINDOWS).toRealPath();
        if (FileSystems.getDefault().supportedFileAttributeViews().contains("posix")) {
            return Files.createTempDirectory(
                    temporary, ".projections-spring-", PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
        }
        return Files.createTempDirectory(temporary, ".projections-spring-");
    }

    /**
     * The temporary directory as Rust's {@code std::env::temp_dir} finds it: {@code TMPDIR}, or on Windows {@code TMP}
     * then {@code TEMP}, else the JDK's own. The runner points these at a directory of its own that it removes when the
     * extractor finishes or is killed, so a build cut short leaves nothing behind; the JDK's {@code java.io.tmpdir}
     * doesn't read them.
     */
    static Path temporaryDirectory(Map<String, String> environment, boolean windows) {
        for (String name : windows ? List.of("TMP", "TEMP") : List.of("TMPDIR")) {
            String value = environment.get(name);
            if (value != null && !value.isEmpty()) {
                return Path.of(value);
            }
        }
        return Path.of(System.getProperty("java.io.tmpdir"));
    }

    /** Removes {@code directory} and everything in it, as far as it can. */
    private static void remove(Path directory) {
        try (Stream<Path> paths = Files.walk(directory)) {
            for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) {
                Files.deleteIfExists(path);
            }
        } catch (IOException | UncheckedIOException leftBehind) {
            // A scratch directory the system's temporary directory keeps is no failure of the extraction.
        }
    }
}
