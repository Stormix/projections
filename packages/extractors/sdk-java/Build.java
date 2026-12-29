import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import javax.tools.JavaCompiler;
import javax.tools.ToolProvider;

/**
 * The Java extractor SDK's build, with the JDK alone (no Maven, Gradle or package registry), run with the JDK's
 * source launcher from the repository's root or this directory:
 *
 * <pre>
 * java packages/extractors/sdk-java/Build.java compile [--out DIR]       the SDK, its libraries and its conformance driver
 * java packages/extractors/sdk-java/Build.java test [--out DIR] [FILTER]  the SDK's and its libraries' tests, those
 *                                                                         whose name holds FILTER
 * </pre>
 *
 * <p>Every source compiles for Java 17 ({@code --release 17}), the SDK's floor, with every lint as an error; on Java 22
 * or newer, the classes the jar keeps for Java 22 ({@code src/main/java22}) compile too, for Java 22, and replace their
 * Java 17 versions in {@code classes/}, as the jar's would on that Java. The output directory holds {@code classes/},
 * the SDK, its testing harness, the built-ins' libraries ({@code spring/}, with their resources, and {@code jpa/}), the
 * built-ins' programs ({@code cmd/}) and the driver, and {@code test-classes/}; it is {@code build/} under this
 * directory unless {@code --out} names another.
 */
public final class Build {
    /** The Java release every source compiles for: the SDK's floor. */
    private static final String RELEASE = "17";
    /** The Java release the jar's versioned classes compile for: the first with the foreign function API. */
    private static final int VERSIONED = 22;

    private Build() {}

    public static void main(String[] args) throws Exception {
        Path sdk = sdkDirectory();
        String command = args.length > 0 ? args[0] : "compile";
        Path out = sdk.resolve("build");
        String filter = "";
        for (int index = 1; index < args.length; index++) {
            if (args[index].equals("--out") && index + 1 < args.length) {
                out = Path.of(args[++index]);
            } else {
                filter = args[index];
            }
        }
        Path classes = out.resolve("classes");
        compile(classes, List.of(), sources(
                sdk.resolve("extractor/src/main/java"),
                sdk.resolve("extractor-testing/src/main/java"),
                sdk.resolve("spring/src/main/java"),
                sdk.resolve("cmd/spring-di/src/main/java"),
                sdk.resolve("jpa/src/main/java"),
                sdk.resolve("cmd/jpa-schema/src/main/java"),
                sdk.resolve("conformance/src/main/java")));
        copy(sdk.resolve("spring/src/main/resources"), classes);
        overlay(classes, out.resolve("classes-" + VERSIONED), List.of(classes), sdk.resolve("extractor/src/main/java" + VERSIONED));
        switch (command) {
            case "compile" -> {}
            case "test" -> {
                Path tests = out.resolve("test-classes");
                compile(tests, List.of(classes), sources(
                        sdk.resolve("extractor/src/test/java"),
                        sdk.resolve("spring/src/test/java"),
                        sdk.resolve("jpa/src/test/java")));
                overlay(tests, out.resolve("test-classes-" + VERSIONED), List.of(classes, tests),
                        sdk.resolve("extractor/src/test/java" + VERSIONED));
                List<String> run = new ArrayList<>(List.of(java()));
                if (Runtime.version().feature() >= VERSIONED) {
                    // The Java 22 classes call the operating system: quiet the JDK's warning that they do.
                    run.add("--enable-native-access=ALL-UNNAMED");
                }
                String classpath = String.join(java.io.File.pathSeparator,
                        classes.toString(),
                        tests.toString(),
                        sdk.resolve("spring/src/test/resources").toString(),
                        sdk.resolve("jpa/src/test/resources").toString());
                run.addAll(List.of("-cp", classpath, "com.githubnext.projections.extractor.TestRunner", filter));
                int status = new ProcessBuilder(run)
                        .inheritIO()
                        .start()
                        .waitFor();
                System.exit(status);
            }
            default -> {
                System.err.println("Build.java: no command " + command + "; it has compile and test");
                System.exit(2);
            }
        }
    }

    /**
     * On Java 22 or newer, compiles {@code sources} (the Java 22 versions of some classes) for Java 22 into {@code
     * versioned}, against {@code classpath}, and puts them in place of their Java 17 versions in {@code classes}, as a
     * multi-release jar's would on that Java. On an older Java, leaves the Java 17 versions.
     */
    private static void overlay(Path classes, Path versioned, List<Path> classpath, Path sources) throws IOException {
        if (Runtime.version().feature() < VERSIONED) {
            return;
        }
        compile(versioned, classpath, sources(sources), VERSIONED);
        try (Stream<Path> files = Files.walk(versioned)) {
            for (Path file : files.filter(Files::isRegularFile).toList()) {
                Path target = classes.resolve(versioned.relativize(file));
                Files.createDirectories(target.getParent());
                Files.copy(file, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            }
        }
    }

    /** This directory: where this file is, whichever directory it runs from. */
    private static Path sdkDirectory() {
        Path here = Path.of("").toAbsolutePath();
        Path nested = here.resolve("packages/extractors/sdk-java");
        return Files.isRegularFile(nested.resolve("Build.java")) ? nested : here;
    }

    /** The {@code java} that runs this build. */
    private static String java() {
        return Path.of(System.getProperty("java.home"), "bin", "java").toString();
    }

    /** Every {@code .java} file under {@code roots}. */
    private static List<Path> sources(Path... roots) {
        List<Path> sources = new ArrayList<>();
        for (Path root : roots) {
            if (!Files.isDirectory(root)) {
                continue;
            }
            try (Stream<Path> files = Files.walk(root)) {
                files.filter(path -> path.toString().endsWith(".java")).sorted().forEach(sources::add);
            } catch (IOException unreadable) {
                throw new UncheckedIOException(unreadable);
            }
        }
        return sources;
    }

    /** Copies every file under {@code resources} into {@code output}, where the classes beside them are. */
    private static void copy(Path resources, Path output) throws IOException {
        try (Stream<Path> files = Files.walk(resources)) {
            for (Path file : files.filter(Files::isRegularFile).sorted().toList()) {
                Path copied = output.resolve(resources.relativize(file).toString());
                Files.createDirectories(copied.getParent());
                Files.copy(file, copied);
            }
        }
    }

    /** Compiles {@code sources} into {@code output}, against {@code classpath}, failing on any warning. */
    private static void compile(Path output, List<Path> classpath, List<Path> sources) throws IOException {
        compile(output, classpath, sources, Integer.parseInt(RELEASE));
    }

    /** Compiles {@code sources} for {@code release} into {@code output}, against {@code classpath}, failing on any warning. */
    private static void compile(Path output, List<Path> classpath, List<Path> sources, int release) throws IOException {
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        if (compiler == null) {
            throw new IllegalStateException("This Java has no compiler: run the build with a JDK, not a JRE");
        }
        // Compiled afresh, so a class whose source is gone isn't left behind.
        if (Files.isDirectory(output)) {
            try (Stream<Path> stale = Files.walk(output)) {
                for (Path path : stale.sorted(java.util.Comparator.reverseOrder()).toList()) {
                    Files.delete(path);
                }
            }
        }
        Files.createDirectories(output);
        List<String> arguments = new ArrayList<>(List.of(
                "--release", String.valueOf(release), "-encoding", "UTF-8", "-Xlint:all", "-Werror", "-d", output.toString()));
        if (!classpath.isEmpty()) {
            arguments.add("-cp");
            arguments.add(String.join(java.io.File.pathSeparator, classpath.stream().map(Path::toString).toList()));
        }
        sources.forEach(source -> arguments.add(source.toString()));
        if (compiler.run(null, null, null, arguments.toArray(String[]::new)) != 0) {
            System.exit(1);
        }
    }
}
