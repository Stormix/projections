package com.githubnext.projections.extractors.spring;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import java.io.File;
import java.io.IOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import javax.tools.ToolProvider;

/**
 * The helper this library ships: first-party Java source using only the JDK and the application's Spring, the same
 * sources the Rust built-in ships until it's removed, and its diagnoses, compiled and run with this JDK without Spring
 * ({@code fixtures/helper-checks}, the Rust built-in's checks).
 */
public final class HelperTest {
    /**
     * The repository this checkout is: where the tests' fixtures are, a few directories up.
     *
     * @return its directory
     */
    public static Path repository() {
        for (Path directory = Fixtures.directory(); directory != null; directory = directory.getParent()) {
            if (Files.isDirectory(directory.resolve(".decisions")) && Files.isDirectory(directory.resolve("packages"))) {
                return directory;
            }
        }
        throw new IllegalStateException("The tests' fixtures aren't in a Projections checkout");
    }

    /** The directory of the helper's sources among this library's resources, as the tests' classpath has them. */
    private static Path helper() {
        try {
            return Path.of(Helper.class.getResource(Helper.RESOURCES + Helper.SOURCES.get(0)).toURI()).getParent().getParent().getParent();
        } catch (URISyntaxException unexpected) {
            throw new IllegalStateException(unexpected);
        }
    }

    @Test
    void theHelperIsFirstPartyJavaSourceUsingOnlyTheJdkAndTheApplicationsSpring() throws IOException {
        List<String> found = new ArrayList<>();
        try (Stream<Path> files = Files.walk(helper())) {
            files.filter(Files::isRegularFile).forEach(file -> found.add(helper().relativize(file).toString().replace('\\', '/')));
        }
        assertEqual(Helper.SOURCES.stream().sorted().toList(), found.stream().sorted().toList());
        for (String source : Helper.SOURCES) {
            for (String line : Files.readAllLines(helper().resolve(source))) {
                if (!line.startsWith("import ")) {
                    continue;
                }
                String name = line.substring("import ".length()).replaceFirst("^static ", "");
                // The JDK's own packages (javax.sql is its java.sql module's) and the application's Spring.
                assertTrue(Stream.of("java.", "javax.sql.", "org.springframework.").anyMatch(name::startsWith), source + " imports " + name);
            }
        }
    }

    @Test
    void theHelperWritesItsDiagnosisAfterTheMarkerTheExtractorReads() throws IOException {
        String constants = Files.readString(helper().resolve("projections/spring/Constants.java"));
        assertTrue(constants.contains("FAILURE_MARKER = \"" + ToolErrors.FAILURE_MARKER + "\";"), constants);
    }

    @Test
    void theHelperAndItsChecksAreTheRustBuiltInsUntilItIsRemoved() throws IOException {
        Path rust = repository().resolve("packages/extractors/spring-beans");
        if (!Files.isDirectory(rust)) {
            return;
        }
        for (String source : Helper.SOURCES) {
            assertEqual(Files.readString(rust.resolve("helper").resolve(source)), Files.readString(helper().resolve(source)));
        }
        Path checks = Fixtures.directory().resolve("helper-checks");
        try (Stream<Path> files = Files.list(checks)) {
            for (Path check : files.toList()) {
                assertEqual(Files.readString(rust.resolve("tests").resolve(check.getFileName())), Files.readString(check));
            }
        }
    }

    /**
     * The helper's MissingService, compiled and run with this JDK: a context that fails because a service it connects to
     * isn't running fails with what it needs; any other failure is Spring's own.
     */
    @Test
    void aContextThatNeedsAMissingServiceFailsWithTheLimitation() throws Exception {
        List<String> lines = checked("MissingServiceCheck", List.of(), "MissingService");
        assertEqual(4, lines.size());
        assertTrue(lines.get(0).startsWith("com.example.App's application context can't start without a service it connects to while starting (java.net.ConnectException: Connection refused). spring-di starts the application without its services"), lines.get(0));
        assertTrue(lines.get(0).endsWith("or set inputs.properties to reach a running service."), lines.get(0));
        assertTrue(lines.get(1).contains("(java.sql.SQLException: Communications link failure)"), lines.get(1));
        assertTrue(lines.get(2).contains("name it in inputs.properties (spring.jpa.database-platform)"), lines.get(2));
        assertEqual("null", lines.get(3));
    }

    /**
     * The helper's MissingSchema, compiled and run with this JDK: a context that reads a table its in-memory database
     * doesn't have, where Hibernate's schema generation would create it, fails leading with the {@code inputs.properties}
     * that turns schema generation on, which spring-di's own defaults turn off; any other failure is Spring's own.
     */
    @Test
    void aContextThatReadsATableItsInMemoryDatabaseLacksFailsNamingHibernatesSchemaGeneration() throws Exception {
        List<String> lines = checked("MissingSchemaCheck", List.of(), "Constants", "MissingSchema", "DataSourceUrls");
        String action = "spring.jpa.properties.jakarta.persistence.schema-generation.database.action";
        assertEqual("none", SpringDiOptions.WITHOUT_SERVICES.get(action));
        String diagnosis = "com.example.App's application context reads a table its in-memory database doesn't have: spring-di starts the application without migrations, SQL scripts or Hibernate's schema generation, so the database starts empty. To let Hibernate create the tables of the application's entities, set inputs.properties "
                + action + " to create.";
        assertEqual(27, lines.size());
        // H2, Spring Boot's embedded database and Derby.
        assertEqual(List.of(diagnosis, diagnosis, diagnosis), lines.subList(0, 3));
        // The application's own DataSource, a pool connecting to a file-backed database, an unknown URL, a second data
        // source that isn't in memory, none, JPA that isn't Spring Boot's, schema generation already on, an unknown
        // database, HSQLDB and a failure that misses no table; then a class the application lacks, or an unresolvable
        // placeholder, while reading the database.
        assertEqual(java.util.Collections.nCopies(12, "null"), lines.subList(3, 15));
        // Data sources' URLs, by the getter each has; unknown when it throws or has none.
        assertEqual(List.of("jdbc:h2:file:./trading", "jdbc:derby:memory:trading", "null", "null"), lines.subList(15, 19));
        // A pool connecting through a data source class of its own is unknown, whatever its URL; a known wrapper
        // (Spring's embedded database, without a pool) is read through what it wraps, an unknown one isn't.
        assertEqual(List.of("null", "jdbc:h2:mem:embedded", "null"), lines.subList(19, 22));
        // Only Spring Boot's own JPA, started before the failure and not customized, generates the schema.
        assertEqual(List.of("true", "false", "false", "false", "false"), lines.subList(22, 27));
    }

    /**
     * The helper's ClasspathNames, compiled and run with this JDK (no Spring and no build): the class loader's own URLs
     * for a jar and a directory whose paths contain spaces and characters URLs encode, given through a symbolic link
     * where there is one, name neither where it is.
     */
    @Test
    void classpathFilesAreNamedWithoutWhereTheBuildOrCachesPutThem() throws Exception {
        Path root = LiveRuns.directory("projections spring-di names");
        // Characters the class loader encodes as no other URL does (`%3d`, `%5b`, `%c3%bc`); `;` separates Windows classpaths.
        String odd = ToolErrors.WINDOWS ? "=[1]" : "=;[1] ü";
        Path classes = Files.createDirectories(root.resolve("build dir" + odd + "/classes"));
        Path library = Files.createDirectories(root.resolve("lib dir" + odd));
        Files.writeString(classes.resolve("messages.properties"), "greeting=Hello\n");
        Process jar = new ProcessBuilder(
                        Path.of(System.getProperty("java.home"), "bin", "jar").toString(), "--create", "--file",
                        library.resolve("common lib.jar").toString(), "-C", classes.toString(), "messages.properties")
                .inheritIO()
                .start();
        assertEqual(0, jar.waitFor());
        if (!ToolErrors.WINDOWS) {
            library = Files.createSymbolicLink(root.resolve("linked lib"), library);
        }
        List<String> lines = checked(
                "ClasspathNamesCheck", List.of(classes, library.resolve("common lib.jar")), "ClasspathNames");
        assertEqual(
                List.of(
                        "URL [file:messages.properties]",
                        "file [messages.properties]",
                        "URL [jar:common lib.jar!/messages.properties]",
                        "file [messages.properties]",
                        "URL [jar:common lib.jar!/messages.properties]",
                        "found common lib.jar"),
                lines);
        LiveRuns.remove(root);
    }

    /**
     * The helper's DependencyPoints, compiled and run with this JDK (no Spring): a parameter is identified by the type it
     * requests and its occurrence among the parameters requesting it, never its position, so one inserted before the
     * others is the only new dependency and every other keeps its identity; an overloaded injection method's parameters
     * are told apart by its parameter types; and a name reflection made up ({@code arg0}) is no name.
     */
    @Test
    void aParameterInsertedBeforeTheOthersShiftsNoDependencysIdentity() throws Exception {
        assertEqual(
                List.of(
                        "Repository Gateway Repository#2 java.util.List<Gateway>",
                        "Audit Repository Gateway Repository#2 java.util.List<Gateway>",
                        "configure(java.lang.String,Repository)",
                        "configure(Repository)",
                        "start",
                        "null",
                        "true false"),
                checked("DependencyPointsCheck", List.of(), "DependencyPoints"));
    }

    /**
     * What the check {@code check} prints, compiled for Java 17 with the helper's {@code sources} and run with them and
     * {@code classpath}.
     */
    private static List<String> checked(String check, List<Path> classpath, String... sources) throws Exception {
        Path output = LiveRuns.directory("spring-check-" + check);
        List<String> arguments = new ArrayList<>(List.of("--release", "17", "-d", output.toString()));
        for (String source : sources) {
            arguments.add(helper().resolve("projections/spring/" + source + ".java").toString());
        }
        arguments.add(Fixtures.directory().resolve("helper-checks/" + check + ".java").toString());
        assertEqual(0, ToolProvider.getSystemJavaCompiler().run(null, null, null, arguments.toArray(String[]::new)));
        List<String> path = new ArrayList<>(List.of(output.toString()));
        classpath.forEach(entry -> path.add(entry.toString()));
        Process run = new ProcessBuilder(
                        Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-cp",
                        String.join(File.pathSeparator, path), "projections.spring." + check)
                .redirectError(ProcessBuilder.Redirect.INHERIT)
                .start();
        String printed = new String(run.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        assertEqual(0, run.waitFor());
        LiveRuns.remove(output);
        return printed.lines().toList();
    }
}
