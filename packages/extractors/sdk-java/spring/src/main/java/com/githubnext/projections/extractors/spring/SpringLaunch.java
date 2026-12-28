package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.ToolException;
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
 * The shared launch of a Spring Boot application, the stage every Spring extractor that runs the application reads it
 * with ({@link #run}): the application's own Gradle or Maven build reports its runtime classpath, and the extractor's
 * helper ({@link LaunchHelper}), compiled against it with the repository's own JDK together with the launch's own
 * helper sources ({@link #SOURCES}), runs the application's main method and writes what it reads. No Spring (or any other
 * library) is bundled. {@code spring-di} is {@code SpringLaunch.run} with its own helper, whose output is the bean
 * model.
 *
 * <pre>{@code
 * LaunchHelper routes = new LaunchHelper(
 *         "spring-routes", Routes.class, "helper/", List.of("projections/routes/Reader.java"), "projections.routes.Reader");
 * LaunchOptions options = LaunchOptions.read(request, "spring-routes");
 * Application application = Application.read(request, options);
 * String written = application == null ? null : SpringLaunch.run(request, application, routes);
 * }</pre>
 */
public final class SpringLaunch {
    /**
     * The launch's helper sources, relative to their directory: {@code Launch} (the helper's process and the start of
     * the application, under {@code SpringApplicationHook}), {@code Start} (how it starts), {@code Runs} and
     * {@code RunListener} (the run, abandoned or held), {@code LaunchBeanFactory}
     * and {@code Databases} (Flyway, Liquibase and SQL scripts switched off) and {@code MainClass}. A helper imports
     * them from {@code projections.spring.launch}.
     */
    public static final List<String> SOURCES = List.of(
            "projections/spring/launch/Launch.java",
            "projections/spring/launch/Start.java",
            "projections/spring/launch/Runs.java",
            "projections/spring/launch/RunListener.java",
            "projections/spring/launch/LaunchBeanFactory.java",
            "projections/spring/launch/Databases.java",
            "projections/spring/launch/MainClass.java");

    /** The directory of the launch's helper sources: their package's. */
    static final String PACKAGE = "projections/spring/launch/";

    /** Where the launch's helper sources are among this library's resources, relative to its package. */
    static final String RESOURCES = "launch/";

    /** The Java release the helper is compiled for: Spring Boot 3's baseline. */
    private static final String RELEASE = "17";

    /** The summary of a JDK that can't be run. */
    private static final String JDK_MISSING =
            "The repository's JDK can't be run: set JAVA_HOME, or put java and javac (17 or newer) on PATH, as the project's own build does";

    /** The variables the build and the helper run with, beside the definition's grants: the JDK and Gradle's home. */
    private static final List<String> FORWARDED = List.of("JAVA_HOME", "GRADLE_USER_HOME");

    private SpringLaunch() {}

    /**
     * What {@code helper} writes of {@code application}: its Gradle or Maven build reports its runtime classpath, and
     * the helper, compiled against it with the repository's JDK ({@code JAVA_HOME}, else {@code javac} and {@code java}
     * on PATH), runs with the application's classes, its main class, every property it starts with and the helper's own
     * arguments. Running it is running repository code, so the run must be trusted; the application is checked
     * ({@link Application#check}) before anything runs. The build and the helper write only in a scratch directory in
     * the system's temporary directory, which is removed after.
     *
     * @param request the request
     * @param application the application
     * @param helper the extractor's helper
     * @return what the helper wrote on stdout
     * @throws ExtractorFailedException the run isn't trusted, or the build, the helper's compilation or the application
     *     failed, saying why in the extractor's words, the helper's diagnosis of a failure its first error
     * @throws IOException the scratch directory the build and the helper write can't be written
     */
    public static String run(Request request, Application application, LaunchHelper helper) throws IOException {
        request.requireTrust();
        application.check();
        Path root = repositoryRoot(request);
        Path project = application.project();
        Map<String, String> environment = new TreeMap<>(request.toolEnvironment(FORWARDED));
        environment.keySet().retainAll(FORWARDED);
        String java = Toolchain.jdkTool(environment.get("JAVA_HOME"), "java", ToolErrors.EXECUTABLE_SUFFIX);
        String javac = Toolchain.jdkTool(environment.get("JAVA_HOME"), "javac", ToolErrors.EXECUTABLE_SUFFIX);
        List<Source> sources = sources(helper);
        for (Source source : sources) {
            if (source.owner().getResource(source.resource()) == null) {
                throw Extractor.fail(
                        "This Projections distribution is missing the Spring helper's sources: install a complete distribution",
                        Diagnostic.of("This Projections distribution is missing the Spring helper source " + source.resource()));
            }
        }
        Path scratch = scratch();
        try {
            Toolchain.Classpath built = application.build() == BuildTool.GRADLE
                    ? Toolchain.gradle(root, project, request, scratch, environment, helper.extractor())
                    : Toolchain.maven(root, project, request, scratch, environment, helper.extractor());
            if (built.runtime().isEmpty()) {
                throw Extractor.fail(
                        "The build reported an empty runtime classpath: set inputs.project to the Spring Boot application's project",
                        Diagnostic.of("The build reported an empty runtime classpath"));
            }
            Path output = Files.createDirectory(scratch.resolve("helper"));
            compile(request, javac, project, scratch, output, built.runtime(), environment, sources, helper.extractor());
            return run(request, java, project, scratch, output, built, application, environment, helper);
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

    /** One of the sources the helper is compiled from: a resource of {@code owner}'s, at {@code path} once written. */
    private record Source(Class<?> owner, String resource, String path) {}

    /**
     * The helper's sources, then the launch's. In that order, the first 100 errors javac shows (the end of which a
     * failure keeps) for a classpath without Spring are the helper's, as they were before the launch was shared, and
     * not {@code Launch}'s missing {@code SpringApplicationHook}, which would read as an application before Spring Boot 3.
     */
    private static List<Source> sources(LaunchHelper helper) {
        List<Source> sources = new ArrayList<>();
        for (String source : helper.sources()) {
            sources.add(new Source(helper.owner(), helper.resources() + source, source));
        }
        for (String source : SOURCES) {
            sources.add(new Source(SpringLaunch.class, RESOURCES + source, source));
        }
        return sources;
    }

    /** Compiles the helper into {@code output}, against the application's own Spring ({@code classpath}). */
    private static void compile(
            Request request,
            String javac,
            Path project,
            Path scratch,
            Path output,
            List<Path> classpath,
            Map<String, String> environment,
            List<Source> sources,
            String extractor)
            throws IOException {
        List<String> arguments = new ArrayList<>(List.of(
                "-d", output.toString(), "--release", RELEASE, "-proc:none", "-encoding", "UTF-8", "-cp",
                Toolchain.joined(classpath)));
        arguments.addAll(Toolchain.QUIET_JAVAC);
        for (Path source : written(sources, scratch.resolve("sources"))) {
            arguments.add(source.toString());
        }
        Path compile = scratch.resolve("javac.args");
        Files.writeString(compile, Toolchain.argumentFile(arguments), StandardCharsets.UTF_8);
        try {
            request.run(Toolchain.command(javac, List.of("@" + compile), project, environment));
        } catch (ToolException error) {
            String said = ToolErrors.unavailable(error, javac, jdk(extractor));
            if (said.contains("SpringApplicationHook")) {
                throw ToolErrors.failing(
                        extractor + " requires Spring Boot 3.0 or newer, which the application's runtime classpath doesn't have: upgrade the application to Spring Boot 3",
                        extractor + " requires Spring Boot 3.0 or newer on the application's runtime classpath: " + said);
            }
            String summary = ToolErrors.missing(error)
                    ? JDK_MISSING
                    : "The Spring helper doesn't compile against the application's runtime classpath: use a JDK 17 or newer, as the project's own build does";
            throw ToolErrors.failing(summary, "Cannot compile the Spring helper against the application's runtime classpath: " + said);
        }
    }

    /** Runs the helper, compiled into {@code output}: what it writes. */
    private static String run(
            Request request,
            String java,
            Path project,
            Path scratch,
            Path output,
            Toolchain.Classpath built,
            Application application,
            Map<String, String> environment,
            LaunchHelper helper)
            throws IOException {
        List<Path> runtime = new ArrayList<>();
        runtime.add(output);
        runtime.addAll(built.runtime());
        List<String> arguments = new ArrayList<>(List.of(
                "-Dfile.encoding=UTF-8", "-Djava.awt.headless=true", "-cp", Toolchain.joined(runtime),
                helper.mainClass()));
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
        Files.writeString(defaults, lines(LaunchOptions.WITHOUT_SERVICES), StandardCharsets.UTF_8);
        arguments.add("--without-services");
        arguments.add(defaults.toString());
        if (!helper.arguments().isEmpty()) {
            arguments.add("--");
            arguments.addAll(helper.arguments());
        }
        Path launch = scratch.resolve("java.args");
        Files.writeString(launch, Toolchain.argumentFile(arguments), StandardCharsets.UTF_8);
        try {
            return request.run(Toolchain.command(java, List.of("@" + launch), project, environment)
                            .purpose("Starting the application's Spring context"))
                    .stdout();
        } catch (ToolException error) {
            String diagnosis = ToolErrors.diagnosis(error);
            if (diagnosis != null) {
                // The diagnosis, with what to do, is the failure's first error, which the run's log shows and shared
                // diagnostics leave out, since it quotes the application's exceptions.
                throw Extractor.fail(
                        helper.extractor() + " couldn't start the application's context; its diagnosis, with what to do, is in the run's log",
                        Diagnostic.of(diagnosis));
            }
            String summary = ToolErrors.missing(error)
                    ? JDK_MISSING
                    : "The Spring helper failed before it could diagnose the application: the run's log says how";
            throw ToolErrors.failing(summary, ToolErrors.unavailable(error, java, jdk(helper.extractor())));
        }
    }

    /** What {@code extractor} requires of the JDK, when it can't be run. */
    private static String jdk(String extractor) {
        return extractor
                + " requires the repository's JDK (17 or newer, with javac): set JAVA_HOME or put java and javac on PATH, as the project's own build does";
    }

    /** {@code name=value} lines of {@code pairs}, in their order. */
    static String lines(Map<String, String> pairs) {
        StringBuilder lines = new StringBuilder();
        pairs.forEach((name, value) -> lines.append(name).append('=').append(value).append('\n'));
        return lines.toString();
    }

    /** The helper's {@code sources}, written from their resources into {@code directory}. */
    private static List<Path> written(List<Source> sources, Path directory) throws IOException {
        List<Path> written = new ArrayList<>();
        for (Source source : sources) {
            Path file = directory.resolve(source.path());
            Files.createDirectories(file.getParent());
            try (InputStream resource = source.owner().getResourceAsStream(source.resource())) {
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
