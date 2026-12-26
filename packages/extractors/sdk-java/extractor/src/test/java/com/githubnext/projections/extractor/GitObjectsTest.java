package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.stream.Stream;

/** Reading a commit from Git objects ({@code repository.mode} {@code git-objects}), with nothing on disk. */
final class GitObjectsTest {
    /** A blob's ID that no repository holds, for a submodule's gitlink. */
    private static final String GITLINK = "0123456789abcdef0123456789abcdef01234567";

    /** What {@code git} writes for {@code arguments} in {@code directory}, run without the user's configuration. */
    private static String git(Path directory, String... arguments) throws Exception {
        List<String> command = new ArrayList<>(List.of("git"));
        command.addAll(List.of(arguments));
        ProcessBuilder builder = new ProcessBuilder(command).directory(directory.toFile());
        builder.environment().put("GIT_CONFIG_NOSYSTEM", "1");
        builder.environment().put("GIT_CONFIG_GLOBAL", ToolPath.windows() ? "NUL" : "/dev/null");
        Process git = builder.redirectError(ProcessBuilder.Redirect.DISCARD).start();
        String output = new String(git.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
        if (git.waitFor() != 0) {
            throw new AssertionError("git " + String.join(" ", arguments) + " failed");
        }
        return output;
    }

    /** A repository holding {@code files} in its index, written as a tree, with its working tree removed. */
    private record Fixture(Path root, String tree, boolean linked) implements AutoCloseable {
        @Override
        public void close() throws IOException {
            delete(root);
        }
    }

    private static Fixture committed(Map<String, byte[]> files, boolean link) throws Exception {
        Path root = Files.createTempDirectory("projections-java-objects");
        git(root, "init", "-q");
        for (Map.Entry<String, byte[]> file : files.entrySet()) {
            Path path = root.resolve(file.getKey());
            Files.createDirectories(path.getParent());
            Files.write(path, file.getValue());
        }
        boolean linked = false;
        if (link) {
            try {
                Files.createSymbolicLink(root.resolve("link"), Path.of("a.txt"));
                linked = true;
            } catch (IOException | UnsupportedOperationException unlinkable) {
                // This platform can't create a symbolic link: the cases that need one say so.
            }
        }
        git(root, "add", "-A");
        // A submodule's gitlink is no file of the revision.
        git(root, "update-index", "--add", "--cacheinfo", "160000," + GITLINK + ",sub");
        String tree = git(root, "write-tree");
        // Nothing on disk is read: the working tree goes.
        try (Stream<Path> entries = Files.list(root)) {
            for (Path entry : entries.filter(entry -> !entry.getFileName().toString().equals(".git")).toList()) {
                delete(entry);
            }
        }
        return new Fixture(root, tree, linked);
    }

    private static Fixture fixture() throws Exception {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("a.txt", bytes("alpha"));
        files.put("src/b.json", bytes("{\"b\": 1}"));
        files.put("src/c/d.py", bytes("x = 1\n"));
        files.put("big.bin", bytes("0123456789"));
        return committed(files, true);
    }

    private static void delete(Path path) throws IOException {
        if (Files.isDirectory(path, java.nio.file.LinkOption.NOFOLLOW_LINKS)) {
            try (Stream<Path> entries = Files.list(path)) {
                for (Path entry : entries.toList()) {
                    delete(entry);
                }
            }
        }
        Files.delete(path);
    }

    private static byte[] bytes(String text) {
        return text.getBytes(StandardCharsets.UTF_8);
    }

    /** A request for {@code tree} in {@code root}'s Git objects, its project {@code project}, scoped to {@code scope}. */
    private static Request request(Path root, String tree, String project, String scope) {
        String scoped = scope == null ? "" : ",\"scope\":[" + scope + "]";
        return Request.read("{\"protocolVersion\":0,\"projection\":{\"id\":\"objects\",\"definition\":{\"id\":\"objects\"}},"
                + "\"repository\":{\"mode\":\"git-objects\",\"git\":{\"directory\":"
                + Json.quote(root.resolve(".git").toString()) + ",\"tree\":" + Json.quote(tree) + "},\"project\":\""
                + project + "\",\"revision\":{\"kind\":\"commit\",\"ref\":\"HEAD\","
                + "\"commit\":\"0123456789abcdef0123456789abcdef01234567\",\"dirty\":false}" + scoped + "},"
                + "\"capabilities\":{\"trusted\":true,\"network\":false}}");
    }

    private static Request request(Fixture fixture) {
        return request(fixture.root(), fixture.tree(), "", null);
    }

    @Test
    void listsTheTreeAndReadsItsFiles() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture);
            List<String> listed = new ArrayList<>(List.of("a.txt", "big.bin", "src/b.json", "src/c/d.py"));
            if (fixture.linked()) {
                listed.add(2, "link");
            }
            assertEqual(listed, request.files());
            assertEqual("{\"b\": 1}", request.readText("src/b.json"));
            assertEqual("x = 1\n", new String(request.readBytes("./src/c/../c/d.py"), StandardCharsets.UTF_8));
            ExtractorInputException submodule = assertThrows(ExtractorInputException.class, () -> request.readText("sub"));
            assertEqual("sub is not a file of the examined revision (it doesn't exist, or Git ignores it)", submodule.getMessage());
            assertThrows(ExtractorInputException.class, () -> request.readText("../outside.txt"));
        }
    }

    @Test
    void listsASymlinkButNeverReadsIt() throws Exception {
        try (Fixture fixture = fixture()) {
            if (!fixture.linked()) {
                return;
            }
            IOException refused = assertThrows(IOException.class, () -> request(fixture).readBytes("link"));
            assertEqual("Not a regular file: link", refused.getMessage());
        }
    }

    @Test
    void refusesAFileOverTheBoundAndKeepsTheNextReadInStep() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture);
            IOException refused = assertThrows(IOException.class, () -> request.readBytes("big.bin", 4));
            assertEqual("Cannot read extractor input big.bin: exceeds 4 bytes", refused.getMessage());
            assertEqual("alpha", request.readText("a.txt"));
            assertEqual("0123456789", new String(request.readBytes("big.bin", 10), StandardCharsets.UTF_8));
        }
    }

    @Test
    void narrowsTheFilesToTheScopeAndRefusesReadsOutsideIt() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture.root(), fixture.tree(), "", "\"src\"");
            assertEqual(List.of("src/b.json", "src/c/d.py"), request.files());
            ExtractorInputException outside = assertThrows(ExtractorInputException.class, () -> request.readText("a.txt"));
            assertTrue(outside.getMessage().contains("outside its declared scope"), outside.getMessage());
        }
    }

    @Test
    void readsANestedProjectsFilesRelativeToIt() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture.root(), fixture.tree(), "src", null);
            assertEqual(List.of("b.json", "c/d.py"), request.files());
            assertEqual("{\"b\": 1}", request.readText("b.json"));
            assertEqual("alpha", request.readText("../a.txt"));
        }
    }

    @Test
    void checksTheSubjectAgainstTheTree() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture);
            assertTrue(request.subjectExists("src"), "src is in the tree");
            assertTrue(!request.subjectExists("gone.txt"), "gone.txt isn't");
            assertTrue(request.subjectMatches("**/*.py"), "a Python file is in the tree");
        }
    }

    @Test
    void hasNoDirectoryOnDisk() throws Exception {
        try (Fixture fixture = fixture()) {
            Request request = request(fixture);
            for (TestRunner.Throwing read : List.<TestRunner.Throwing>of(request::root, () -> request.resolvePath("a.txt"))) {
                IllegalStateException refused = assertThrows(IllegalStateException.class, read);
                assertEqual("This request has no repository.root, so the extractor can't read the examined revision",
                        refused.getMessage());
            }
            assertEqual(null, request.checkout());
        }
    }

    @Test
    void refusesATreeThatIsNotAnObjectId() throws Exception {
        try (Fixture fixture = fixture()) {
            for (String tree : List.of("HEAD", "--output=x")) {
                IllegalStateException refused =
                        assertThrows(IllegalStateException.class, () -> request(fixture.root(), tree, "", null).files());
                assertEqual("repository.git.tree must be a Git object ID", refused.getMessage());
            }
        }
    }

    @Test
    void refusesATreeWhosePathsAreNotUtf8() throws Exception {
        if (ToolPath.windows()) {
            // Windows' Git writes names as UTF-8 alone.
            return;
        }
        try (Fixture fixture = fixture()) {
            // "x\xff" decodes leniently as "x\ufffd", another name the tree may hold, so it is refused, never aliased.
            String blob = git(fixture.root(), "rev-parse", fixture.tree() + ":a.txt");
            ProcessBuilder builder = new ProcessBuilder("git", "update-index", "--index-info").directory(fixture.root().toFile());
            builder.environment().put("GIT_CONFIG_NOSYSTEM", "1");
            builder.environment().put("GIT_CONFIG_GLOBAL", "/dev/null");
            Process index = builder.start();
            try (var input = index.getOutputStream()) {
                input.write(bytes("100644 " + blob + "\tx"));
                input.write(new byte[] {(byte) 0xff, '\n'});
            }
            assertEqual(0, index.waitFor());
            String tree = git(fixture.root(), "write-tree");
            IllegalStateException refused =
                    assertThrows(IllegalStateException.class, () -> request(fixture.root(), tree, "", null).files());
            assertEqual("Git tree paths are not UTF-8", refused.getMessage());
        }
    }

    @Test
    void givesEachOfSeveralThreadsItsOwnFilesBytes() throws Exception {
        // Sizes past a pipe's buffer, so interleaved reads would split one file's bytes across another's.
        Map<String, byte[]> expected = new LinkedHashMap<>();
        for (int index = 0; index < 48; index++) {
            byte[] data = new byte[1 + index * 3001];
            Arrays.fill(data, (byte) (index % 251));
            expected.put("f" + index + ".bin", data);
        }
        try (Fixture fixture = committed(expected, false)) {
            Request request = request(fixture);
            List<String> wrong = Collections.synchronizedList(new ArrayList<>());
            List<Thread> threads = new ArrayList<>();
            for (int seed = 0; seed < 8; seed++) {
                List<String> names = new ArrayList<>();
                for (int round = 0; round < 4; round++) {
                    names.addAll(expected.keySet());
                }
                Collections.shuffle(names, new Random(seed));
                Thread thread = new Thread(() -> {
                    for (String name : names) {
                        try {
                            if (!Arrays.equals(expected.get(name), request.readBytes(name))) {
                                wrong.add(name);
                            }
                        } catch (IOException | RuntimeException | Error failed) {
                            wrong.add(name + ": " + failed);
                        }
                    }
                });
                threads.add(thread);
                thread.start();
            }
            for (Thread thread : threads) {
                thread.join();
            }
            assertEqual(List.of(), wrong);
        }
    }
}
