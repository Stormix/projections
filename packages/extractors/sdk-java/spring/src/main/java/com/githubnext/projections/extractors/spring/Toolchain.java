package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.ToolCommand;
import com.githubnext.projections.extractor.ToolException;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The project's own toolchain: its Gradle or Maven build, which reports the application's runtime classpath, and its
 * JDK, which compiles and runs the helper ({@link SpringLaunch}).
 */
final class Toolchain {
    /** The {@code javac} options that keep a compilation that succeeds from writing warnings or notes. */
    static final List<String> QUIET_JAVAC = List.of("-nowarn", "-XDsuppressNotes");

    /** Where the Gradle init script lists {@link #QUIET_JAVAC} for every Java compilation of the project's build. */
    private static final String QUIET_JAVAC_PLACEHOLDER = "PROJECTIONS_QUIET_JAVAC";

    /**
     * Reports the selected project's runtime classpath and class directories, moves every project's build output into
     * the extraction's scratch directory, and quiets every Java compilation's warnings and notes: it drops the lint the
     * build enables ({@code -Xlint…} arguments and {@code options.deprecation}), which javac reports whatever
     * {@code -nowarn} says, and adds {@link #QUIET_JAVAC}, listed where {@link #QUIET_JAVAC_PLACEHOLDER} is.
     */
    private static final String GRADLE_INIT = """
            // Projections spring-di: reports the runtime classpath of the selected project.
            def options = gradle.startParameter.projectProperties
            def output = new File(options['projections.output'])
            def buildRoot = new File(options['projections.buildRoot'])
            def selected = new File(options['projections.project']).canonicalFile
            gradle.allprojects { project ->
                // A build directory of its own per project: '_' doubled and ':' as '_-', so no two project paths share one.
                project.layout.buildDirectory.set(new File(buildRoot, project.path == ':' ? '_root' : project.path.substring(1).replace('_', '__').replace(':', '_-')))
                // Every Java compilation is quiet: as it starts, after the build's own configuration, without the lint it enables.
                project.tasks.withType(JavaCompile).configureEach { task ->
                    task.doFirst {
                        task.options.deprecation = false
                        task.options.compilerArgs = task.options.compilerArgs.findAll { !it.toString().startsWith('-Xlint') } + PROJECTIONS_QUIET_JAVAC
                    }
                }
                if (project.projectDir.canonicalFile == selected) {
                    project.plugins.withId('java') {
                        project.tasks.register('projectionsClasspath') { task ->
                            def main = project.extensions.getByName('sourceSets').getByName('main')
                            def runtime = main.runtimeClasspath
                            def classes = main.output.classesDirs
                            task.dependsOn(runtime)
                            task.doLast {
                                output.text = runtime.files.collect { it.absolutePath }.join(File.pathSeparator) + '\\n' +
                                    classes.files.collect { it.absolutePath }.join(File.pathSeparator) + '\\n'
                            }
                        }
                    }
                }
            }
            """;

    /** The summary of a build that ran and failed. */
    private static final String BUILD_FAILED =
            "The project's build failed: make it build where extraction runs, with the JDK and anything else it needs";

    private Toolchain() {}

    /** The runtime classpath a build reported, and the directories of the project's own classes. */
    record Classpath(List<Path> runtime, List<Path> classes) {}

    /**
     * The project's build wrapper ({@code gradlew}, {@code mvnw}) in the project or a parent directory up to the
     * repository's root, {@code root}, and never above it, or the tool on PATH. Both paths are compared made absolute
     * and normalized, so a root spelled {@code /repo/.} is still the boundary; a project outside the root finds no
     * wrapper. On Windows the wrapper is Gradle's {@code gradlew.bat} or Maven's {@code mvnw.cmd}.
     */
    static String launcher(Path root, Path project, String wrapper, String tool) {
        String named = ToolErrors.WINDOWS ? wrapper + (wrapper.equals("gradlew") ? ".bat" : ".cmd") : wrapper;
        Path boundary = root.toAbsolutePath().normalize();
        for (Path directory = project.toAbsolutePath().normalize();
                directory != null && directory.startsWith(boundary);
                directory = directory.getParent()) {
            Path candidate = directory.resolve(named);
            if (Files.isRegularFile(candidate)) {
                return candidate.toString();
            }
        }
        return tool;
    }

    /**
     * A JDK tool: under {@code JAVA_HOME/bin}, with the platform's executable suffix, or else the bare name, which the
     * tool's PATH resolves.
     */
    static String jdkTool(String javaHome, String tool, String suffix) {
        if (javaHome == null) {
            return tool;
        }
        return Path.of(javaHome).resolve("bin").resolve(tool + suffix).toString();
    }

    /** One quoted argument per line of a {@code javac} or {@code java} argument file. */
    static String argumentFile(List<String> arguments) {
        StringBuilder file = new StringBuilder();
        for (String argument : arguments) {
            file.append('"').append(argument.replace("\\", "\\\\").replace("\"", "\\\"")).append("\"\n");
        }
        return file.toString();
    }

    /** {@link #GRADLE_INIT} with {@link #QUIET_JAVAC} as the Groovy list it adds to each compilation's arguments. */
    static String gradleInit() {
        List<String> quoted = QUIET_JAVAC.stream().map(option -> "'" + option + "'").toList();
        return GRADLE_INIT.replace(QUIET_JAVAC_PLACEHOLDER, "[" + String.join(", ", quoted) + "]");
    }

    /** Builds the selected Gradle project's main classes and reads its runtime classpath, for {@code extractor}. */
    static Classpath gradle(
            Path root, Path project, Request request, Path scratch, Map<String, String> environment, String extractor)
            throws IOException {
        String executable = launcher(root, project, "gradlew", "gradle");
        Path init = scratch.resolve("projections.init.gradle");
        Files.writeString(init, gradleInit(), StandardCharsets.UTF_8);
        Path report = scratch.resolve("classpath.txt");
        List<String> arguments = List.of(
                "--no-daemon",
                "--quiet",
                "--console=plain",
                "--no-configuration-cache",
                "--init-script",
                init.toString(),
                "--project-cache-dir",
                scratch.resolve("gradle").toString(),
                "-Pprojections.output=" + report,
                "-Pprojections.buildRoot=" + scratch.resolve("build"),
                "-Pprojections.project=" + project,
                "projectionsClasspath");
        try {
            request.run(command(executable, arguments, project, environment));
        } catch (ToolException error) {
            String said = ToolErrors.unavailable(
                    error,
                    executable,
                    extractor + " runs the project's Gradle build: commit the Gradle wrapper (gradlew) or put gradle on PATH");
            // The task exists only in a project that applies the java plugin; any other failure is the build's own.
            if (said.contains("'projectionsClasspath' not found")) {
                throw ToolErrors.failing(
                        "inputs.project isn't a Java project: set it to the Spring Boot application's project, which applies the java plugin",
                        "The project's Gradle build failed. inputs.project must be the Spring Boot application's project, which applies the java plugin: "
                                + said);
            } else if (ToolErrors.missing(error)) {
                throw ToolErrors.failing(
                        "Gradle can't be run: commit the Gradle wrapper (gradlew), or put gradle on PATH where extraction runs",
                        "The project's Gradle build failed: " + said);
            } else {
                throw ToolErrors.failing(BUILD_FAILED, "The project's Gradle build failed: " + said);
            }
        }
        List<String> lines = reported(report, "Gradle").lines().toList();
        return new Classpath(split(lines.isEmpty() ? null : lines.get(0)), split(lines.size() > 1 ? lines.get(1) : null));
    }

    /** Compiles the Maven project and reads its runtime classpath, for {@code extractor}. */
    static Classpath maven(
            Path root, Path project, Request request, Path scratch, Map<String, String> environment, String extractor) {
        String executable = launcher(root, project, "mvnw", "mvn");
        Path report = scratch.resolve("classpath.txt");
        List<String> arguments = List.of(
                "--batch-mode",
                "--quiet",
                "-f",
                project.resolve("pom.xml").toString(),
                "-Dmaven.test.skip=true",
                "-Dmdep.outputFile=" + report,
                "-DincludeScope=runtime",
                "process-classes",
                "dependency:build-classpath");
        try {
            request.run(command(executable, arguments, project, environment));
        } catch (ToolException error) {
            String said = ToolErrors.unavailable(
                    error,
                    executable,
                    extractor + " runs the project's Maven build: commit the Maven wrapper (mvnw) or put mvn on PATH");
            String summary = ToolErrors.missing(error)
                    ? "Maven can't be run: commit the Maven wrapper (mvnw), or put mvn on PATH where extraction runs"
                    : BUILD_FAILED;
            throw ToolErrors.failing(summary, "The project's Maven build failed: " + said);
        }
        String text = reported(report, "Maven");
        // The project's own classes come first, as Spring Boot's launcher orders them.
        Path classes = project.resolve("target").resolve("classes");
        List<Path> classpath = new ArrayList<>();
        classpath.add(classes);
        classpath.addAll(split(text));
        return new Classpath(classpath, List.of(classes));
    }

    /** {@code paths} joined with the path separator, failing for one that holds it. */
    static String joined(List<Path> paths) {
        List<String> names = new ArrayList<>();
        for (Path path : paths) {
            String name = path.toString();
            if (name.contains(File.pathSeparator)) {
                throw new IllegalStateException("A classpath entry contains the path separator");
            }
            names.add(name);
        }
        return String.join(File.pathSeparator, names);
    }

    /** {@code tool} with {@code arguments}, run in {@code directory} with {@code environment} over the tool's own. */
    static ToolCommand command(String tool, List<String> arguments, Path directory, Map<String, String> environment) {
        ToolCommand command = new ToolCommand(tool, arguments).workingDirectory(directory);
        environment.forEach(command::environment);
        return command;
    }

    /** The classpath report the build ({@code build}) wrote at {@code report}. */
    private static String reported(Path report, String build) {
        try {
            return Files.readString(report, StandardCharsets.UTF_8);
        } catch (IOException unreported) {
            throw new IllegalStateException(build + " did not report the runtime classpath", unreported);
        }
    }

    /** The paths of one line of a classpath report. */
    private static List<Path> split(String line) {
        List<Path> paths = new ArrayList<>();
        if (line == null) {
            return paths;
        }
        for (String path : line.strip().split(File.pathSeparator, -1)) {
            if (!path.isEmpty()) {
                paths.add(Path.of(path));
            }
        }
        return paths;
    }
}
