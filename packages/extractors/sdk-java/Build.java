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
 * <p>Every source compiles for Java 17 ({@code --release 17}), the SDK's floor, with every lint as an error. The output
 * directory holds {@code classes/}, the SDK, its testing harness, the built-ins' libraries ({@code spring/}) and the
 * driver, and {@code test-classes/}; it is {@code build/} under this directory unless {@code --out} names another.
 */
public final class Build {
    /** The Java release every source compiles for: the SDK's floor. */
    private static final String RELEASE = "17";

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
                sdk.resolve("conformance/src/main/java")));
        switch (command) {
            case "compile" -> {}
            case "test" -> {
                Path tests = out.resolve("test-classes");
                compile(tests, List.of(classes), sources(
                        sdk.resolve("extractor/src/test/java"), sdk.resolve("spring/src/test/java")));
                String classpath = String.join(java.io.File.pathSeparator,
                        classes.toString(), tests.toString(), sdk.resolve("spring/src/test/resources").toString());
                int status = new ProcessBuilder(
                                java(), "-cp", classpath,
                                "com.githubnext.projections.extractor.TestRunner", filter)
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

    /** Compiles {@code sources} into {@code output}, against {@code classpath}, failing on any warning. */
    private static void compile(Path output, List<Path> classpath, List<Path> sources) throws IOException {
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
                "--release", RELEASE, "-encoding", "UTF-8", "-Xlint:all", "-Werror", "-d", output.toString()));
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
