package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.json.JsonBoolean;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Comparator;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Runs the built-in as the extractor process ({@link LiveExtractor}) over a revision written for a test, with the tools
 * on its PATH and in its {@code JAVA_HOME} the test says: POSIX shell scripts that answer as the real tools do.
 */
public final class LiveRuns {
    private LiveRuns() {}

    /**
     * A new, empty directory for {@code name} under the directory the tests were built in, by its real path.
     *
     * @param name the directory's name
     * @return its path
     * @throws IOException it can't be made
     */
    public static Path directory(String name) throws IOException {
        Path directory;
        try {
            directory = Path.of(LiveRuns.class.getProtectionDomain().getCodeSource().getLocation().toURI())
                    .getParent()
                    .resolve(name);
        } catch (URISyntaxException unexpected) {
            throw new IllegalStateException(unexpected);
        }
        remove(directory);
        return Files.createDirectories(directory).toRealPath();
    }

    /**
     * Writes {@code files} into {@code root}: each path's {@code content}, or the fixture file it is {@code from}, and
     * executable when it says so.
     *
     * @param files the files, by path relative to {@code root}
     * @param root where to write them
     * @throws IOException one can't be written
     */
    public static void write(JsonObject files, Path root) throws IOException {
        for (Map.Entry<String, JsonValue> entry : files.entrySet()) {
            JsonObject file = (JsonObject) entry.getValue();
            Path path = root.resolve(entry.getKey());
            Files.createDirectories(path.getParent());
            if (file.string("from") != null) {
                Files.copy(Fixtures.directory().resolve(file.string("from")), path);
            } else {
                Files.writeString(path, file.string("content"), StandardCharsets.UTF_8);
            }
            if (JsonBoolean.TRUE.equals(file.get("executable"))) {
                Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rwxr-xr-x"));
            }
        }
    }

    /**
     * What the extractor process writes on stdout for {@code inputs} over the revision at {@code root}, run with only
     * {@code path} as its PATH and {@code javaHome}, when given, as its {@code JAVA_HOME}; its stderr is
     * {@code extractor.log} in the revision.
     *
     * @param inputs the definition's inputs
     * @param root the revision
     * @param path the PATH
     * @param javaHome the JAVA_HOME, or null
     * @return its stdout
     * @throws IOException it can't be run
     * @throws InterruptedException waiting for it was interrupted
     */
    public static String run(JsonValue inputs, Path root, Path path, Path javaHome) throws IOException, InterruptedException {
        return run(LiveExtractor.class, inputs, root, path, javaHome);
    }

    /**
     * {@link #run(JsonValue, Path, Path, Path)} for the extractor whose main class is {@code extractor}.
     *
     * @param extractor the extractor's main class
     * @param inputs the definition's inputs
     * @param root the revision
     * @param path the PATH
     * @param javaHome the JAVA_HOME, or null
     * @return its stdout
     * @throws IOException it can't be run
     * @throws InterruptedException waiting for it was interrupted
     */
    public static String run(Class<?> extractor, JsonValue inputs, Path root, Path path, Path javaHome)
            throws IOException, InterruptedException {
        Path temporary = Files.createDirectories(root.resolveSibling(root.getFileName() + ".tmp"));
        ProcessBuilder builder = new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "java").toString(),
                "-cp",
                System.getProperty("java.class.path"),
                extractor.getName());
        Map<String, String> environment = builder.environment();
        environment.clear();
        environment.put("PATH", path.toString());
        // The runner's temporary directory, as it passes it to an extractor.
        environment.put(ToolErrors.WINDOWS ? "TMP" : "TMPDIR", temporary.toString());
        if (javaHome != null) {
            environment.put("JAVA_HOME", javaHome.toString());
        }
        builder.redirectError(root.resolve("extractor.log").toFile());
        Process process = builder.start();
        try (OutputStream stdin = process.getOutputStream()) {
            stdin.write(Fixtures.request(inputs, true, root).getBytes(StandardCharsets.UTF_8));
        }
        String stdout = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        process.waitFor();
        return stdout;
    }

    /**
     * Removes {@code directory} and everything in it, when it is there.
     *
     * @param directory the directory
     * @throws IOException it can't be removed
     */
    public static void remove(Path directory) throws IOException {
        if (!Files.exists(directory)) {
            return;
        }
        try (Stream<Path> paths = Files.walk(directory)) {
            for (Path path : paths.sorted(Comparator.reverseOrder()).toList()) {
                Files.delete(path);
            }
        } catch (UncheckedIOException unreadable) {
            throw unreadable.getCause();
        }
    }
}
