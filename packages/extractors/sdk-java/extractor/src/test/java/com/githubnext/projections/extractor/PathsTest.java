package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.schema.Entity;
import com.githubnext.projections.extractor.schema.Extraction;
import com.githubnext.projections.extractor.testing.Composition;
import com.githubnext.projections.extractor.testing.Preservation;
import com.githubnext.projections.extractor.testing.PreservationException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** Reading the revision's files safely, drawing a graph, and the extension conformance harness. */
final class PathsTest {
    /** A request for a materialized copy of the revision in {@code root}, its project {@code project}. */
    private static Request request(Path root, String project, String scope) {
        return request(root, project, scope, "");
    }

    /** {@link #request(Path, String, String)}, with {@code more} of the repository's members (each after a comma). */
    private static Request request(Path root, String project, String scope, String more) {
        String scoped = (scope == null ? "" : ",\"scope\":[" + scope + "]") + more;
        return Request.read("{\"protocolVersion\":0,\"projection\":{\"id\":\"p\",\"definition\":{\"id\":\"p\"}},"
                + "\"repository\":{\"mode\":\"materialized\",\"root\":" + Json.quote(root.toString())
                + ",\"project\":\"" + project + "\",\"revision\":{\"kind\":\"commit\",\"ref\":\"HEAD\","
                + "\"commit\":\"0123456789abcdef0123456789abcdef01234567\",\"dirty\":false}" + scoped + "},"
                + "\"capabilities\":{\"trusted\":true,\"network\":false}}");
    }

    @Test
    void readsTheRevisionsFilesInsideItAlone() throws Exception {
        Path root = Files.createTempDirectory("projections-java-paths");
        if (!NoFollow.available(root)) {
            // Without a no-follow directory walk (Windows, macOS before Java 24), a read is refused, never risked.
            Files.writeString(root.resolve("a.txt"), "a");
            java.io.IOException refused = assertThrows(java.io.IOException.class, () -> request(root, "", null).readText("a.txt"));
            assertTrue(refused.getMessage().contains("SecureDirectoryStream"), refused.getMessage());
            return;
        }
        Files.createDirectories(root.resolve("app/src"));
        Files.writeString(root.resolve("app/src/a.txt"), "é");
        Files.writeString(root.resolve("shared.txt"), "shared");
        Files.createSymbolicLink(root.resolve("app/link.txt"), root.resolve("shared.txt"));
        Request request = request(root, "app", null);
        assertEqual("é", request.readText("src/a.txt"));
        assertEqual("shared", request.readText("../shared.txt"));
        assertEqual("app/src", request.repositoryPath("./src/"));
        assertThrows(ExtractorInputException.class, () -> request.readText("../../outside.txt"));
        ExtractorInputException linked = assertThrows(ExtractorInputException.class, () -> request.readText("link.txt"));
        assertEqual("Extractor input may not traverse symlinks: app/link.txt", linked.getMessage());
        assertThrows(ExtractorInputException.class, () -> request.readText("src/missing.txt"));
        Files.write(root.resolve("app/src/b.bin"), new byte[] {(byte) 0xff});
        assertThrows(java.io.IOException.class, () -> request(root, "app", null).readText("src/b.bin"));
        ExtractorInputException outside =
                assertThrows(ExtractorInputException.class, () -> request(root, "app", "\"app/src\"").readText("../shared.txt"));
        assertTrue(outside.getMessage().startsWith("The extractor read shared.txt, outside its declared scope (app/src)"), outside.getMessage());
        assertEqual("é", new String(request.readBytes("src/a.txt", 2), StandardCharsets.UTF_8));
        assertThrows(java.io.IOException.class, () -> request(root, "app", null).readBytes("src/a.txt", 1));
    }

    @Test
    void readsTheRunnersCopyWithNoLinksInItOnEveryPlatform() throws Exception {
        Path root = Files.createTempDirectory("projections-java-root");
        Path copy = Files.createTempDirectory("projections-java-link-free");
        Files.createDirectories(root.resolve("app/src"));
        Files.createDirectories(copy.resolve("app/src"));
        Files.writeString(root.resolve("app/src/a.txt"), "in the checkout");
        Files.writeString(copy.resolve("app/src/a.txt"), "in the copy");
        Files.writeString(root.resolve("app/src/left-out.txt"), "a link or special file, which the copy leaves out");
        Request request = request(root, "app", null, ",\"linkFree\":{\"root\":" + Json.quote(copy.toString()) + "}");
        // Read where NoFollow is unavailable too (Windows and macOS on Java 17 to 21): the copy needs no walk.
        assertEqual("in the copy", request.readText("src/a.txt"));
        java.io.IOException absent = assertThrows(java.io.IOException.class, () -> request.readText("src/left-out.txt"));
        assertTrue(absent.getMessage().contains("isn't in the runner's copy"), absent.getMessage());
        assertThrows(java.io.IOException.class, () -> request.readBytes("src/a.txt", 1));
        // What the checkout holds now doesn't matter: a file a tool removed after the copy was made still reads.
        Files.delete(root.resolve("app/src/a.txt"));
        assertEqual("in the copy", request(root, "app", null, ",\"files\":{\"file\":" + Json.quote(listing(
                "app/src/a.txt", "app/src/left-out.txt").toString()) + "},\"linkFree\":{\"root\":" + Json.quote(copy.toString())
                + "}").readText("src/a.txt"));
    }

    @Test
    void readsFromTheCopyStayWithinTheScopeAndTheCopy() throws Exception {
        Path root = Files.createTempDirectory("projections-java-root");
        Path copy = Files.createTempDirectory("projections-java-link-free");
        Path outside = Files.createTempDirectory("projections-java-outside");
        Files.writeString(outside.resolve("secret.txt"), "outside the copy");
        for (Path base : List.of(root, copy)) {
            Files.createDirectories(base.resolve("app/src"));
            Files.writeString(base.resolve("app/src/a.txt"), "a");
            Files.writeString(base.resolve("shared.txt"), "shared");
        }
        String linkFree = ",\"linkFree\":{\"root\":" + Json.quote(copy.toString()) + "}";
        Request scoped = request(root, "app", "\"app/src\"", linkFree);
        assertEqual("a", scoped.readText("src/a.txt"));
        ExtractorInputException outsideScope = assertThrows(ExtractorInputException.class, () -> scoped.readText("../shared.txt"));
        assertTrue(outsideScope.getMessage().startsWith("The extractor read shared.txt, outside its declared scope"), outsideScope.getMessage());
        Request request = request(root, "app", null, linkFree);
        assertThrows(ExtractorInputException.class, () -> request.readText("../../secret.txt"));
        assertThrows(ExtractorInputException.class, () -> request.readText(outside.resolve("secret.txt").toString()));
        // The runner never writes a link into the copy; were one there, a read through it is refused all the same.
        Path link = copy.resolve("app/linked");
        try {
            Files.createSymbolicLink(link, outside);
        } catch (UnsupportedOperationException | java.io.IOException unprivileged) {
            return; // Windows makes a symlink only with a privilege the runner may lack.
        }
        Files.createDirectories(root.resolve("app/linked"));
        Files.writeString(root.resolve("app/linked/secret.txt"), "listed");
        ExtractorInputException linked = assertThrows(ExtractorInputException.class, () -> request.readText("linked/secret.txt"));
        assertEqual("Extractor input may not traverse symlinks: app/linked/secret.txt", linked.getMessage());
    }

    /** A file listing the revision's {@code files}, as the runner writes {@code repository.files.file}. */
    private static Path listing(String... files) throws java.io.IOException {
        Path listing = Files.createTempFile("projections-java-files", ".json");
        Files.writeString(listing, "[" + String.join(",", java.util.Arrays.stream(files).map(Json::quote).toList()) + "]");
        return listing;
    }

    @Test
    void refusesALinkOrJunctionAndBoundsAnOpenThatWaits() throws Exception {
        assertTrue(NoFollow.linkLike(attributes(false, true, false)), "a symlink");
        assertTrue(NoFollow.linkLike(attributes(true, false, true)), "a junction: a directory that is also other");
        assertTrue(!NoFollow.linkLike(attributes(true, false, false)), "a directory");
        assertTrue(!NoFollow.linkLike(attributes(false, false, true)), "a FIFO or device, refused as no regular file instead");
        long start = System.nanoTime();
        java.io.IOException waited = assertThrows(java.io.IOException.class, () -> NoFollow.bounded(() -> {
            try {
                Thread.sleep(60_000);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            return null;
        }, Path.of("fifo"), 1));
        assertTrue(waited.getMessage().startsWith("Not a regular file or directory: fifo didn't open in 1 seconds"), waited.getMessage());
        assertTrue(System.nanoTime() - start < 10_000_000_000L, "the open is abandoned once its time is up");
        Path root = Files.createTempDirectory("projections-java-fifo");
        if (NoFollow.available(root) && fifo(root.resolve("pipe"))) {
            Files.writeString(root.resolve("listed.txt"), "");
            java.io.IOException fifo = assertThrows(java.io.IOException.class, () -> request(root, "", null).readText("pipe"));
            assertTrue(fifo.getMessage().contains("pipe"), fifo.getMessage());
        }
    }

    /** Makes a FIFO at {@code path} with {@code mkfifo}: whether it could, never on Windows, which has neither. */
    private static boolean fifo(Path path) throws Exception {
        return !ToolPath.windows() && new ProcessBuilder("mkfifo", path.toString()).start().waitFor() == 0;
    }

    /** File attributes of a path read without following it, as the JDK reports them. */
    private static java.nio.file.attribute.BasicFileAttributes attributes(boolean directory, boolean link, boolean other) {
        return new java.nio.file.attribute.BasicFileAttributes() {
            @Override
            public java.nio.file.attribute.FileTime lastModifiedTime() {
                return null;
            }

            @Override
            public java.nio.file.attribute.FileTime lastAccessTime() {
                return null;
            }

            @Override
            public java.nio.file.attribute.FileTime creationTime() {
                return null;
            }

            @Override
            public boolean isRegularFile() {
                return !directory && !link && !other;
            }

            @Override
            public boolean isDirectory() {
                return directory;
            }

            @Override
            public boolean isSymbolicLink() {
                return link;
            }

            @Override
            public boolean isOther() {
                return other;
            }

            @Override
            public long size() {
                return 0;
            }

            @Override
            public Object fileKey() {
                return null;
            }
        };
    }

    @Test
    void saysWhyWindowsCantWriteAName() {
        assertEqual(null, RepositoryPaths.windowsReason("src/a.txt"));
        assertEqual("Windows doesn't allow ':' in file names", RepositoryPaths.windowsReason("a:b"));
        assertEqual("Windows drops a trailing dot or space from file names", RepositoryPaths.windowsReason("dir./a"));
        assertEqual("COM1 is a reserved device name on Windows", RepositoryPaths.windowsReason("COM1.txt"));
    }

    @Test
    void drawsAGraphOnceByIdInOrder() {
        Graph graph = new Graph("spring");
        graph.add(new Entity().id("spring:b").kind("bean").label("B"));
        graph.add(new Entity().id("spring:a").kind("bean").label("A"));
        graph.add(new Entity().id("spring:a").kind("bean").label("ignored"));
        graph.connect("injects", "spring:a", "spring:b");
        assertThrows(IllegalArgumentException.class, () -> graph.draw(new Entity().id("spring:c").kind("bean").label("C")));
        assertEqual("team:owner", graph.draw(new Entity().id("team:owner").kind("owner").label("O")));
        Extraction extraction = graph.toExtraction("graph/v0");
        assertEqual(List.of("spring:a", "spring:b", "team:owner"), extraction.entities().stream().map(Entity::id).toList());
        assertEqual("A", extraction.entities().get(0).label());
        assertEqual("injects:spring:a->spring:b", extraction.relationships().get(0).id());
    }

    @Test
    void checksAnExtensionPreservesItsBuiltIn() {
        Extraction builtIn = new Extraction().schema("graph/v0");
        builtIn.entities().add(new Entity().id("a").kind("k").label("A"));
        Composition composition = Preservation.compose(() -> copy(builtIn), () -> {
            Extraction extended = copy(builtIn);
            extended.entities().add(new Entity().id("team:x").kind("k").label("X"));
            return extended;
        });
        assertEqual(List.of("team:x"), composition.added());
        PreservationException changed = assertThrows(PreservationException.class, () -> Preservation.compose(() -> copy(builtIn), () -> {
            Extraction extended = copy(builtIn);
            extended.entities().get(0).label("B");
            return extended;
        }));
        assertEqual("The extension changed built-in item a", changed.getMessage());
        for (String previous : List.of("\"b\"", "[1]", "[\" \\u00a0\"]", "null")) {
            PreservationException malformed = assertThrows(PreservationException.class, () -> Preservation.compose(() -> copy(builtIn), () -> {
                Extraction extended = copy(builtIn);
                extended.entities().get(0).json().put("previousIds", com.githubnext.projections.extractor.json.Json.parse(previous));
                return extended;
            }));
            assertTrue(malformed.getMessage().contains("aren't a list of nonblank IDs"), previous + ": " + malformed.getMessage());
        }
    }

    @Test
    void refusesOnWindowsANameWindowsCantHold() throws Exception {
        ExtractorInputException refused = assertThrows(
                ExtractorInputException.class, () -> RepositoryPaths.requireWindowsNames("a/b?.txt", List.of("a", "b?.txt"), true));
        assertTrue(refused.getMessage().startsWith("Extractor input a/b?.txt can't name a file on Windows: "), refused.getMessage());
        RepositoryPaths.requireWindowsNames("a/b?.txt", List.of("a", "b?.txt"), false);
        assertEqual(null, RepositoryPaths.windowsReason("CON\u2003.txt"));
        assertTrue(RepositoryPaths.windowsReason("CON  .txt") != null, "ASCII spaces after a device name");
    }

    @Test
    void returnsPromptlyWhenAReadStalledOnAFifoIsInterrupted() throws Exception {
        Path root = Files.createTempDirectory("projections-java-fifo-interrupt");
        if (!fifo(root.resolve("pipe"))) {
            return;
        }
        List<String> segments = List.of("pipe", "a.txt");
        Path shown = root.resolve("pipe/a.txt");
        if (NativeReads.available()) {
            // The operating system's calls open a directory with O_DIRECTORY and O_NONBLOCK: a FIFO is refused at once.
            java.io.IOException refused = assertThrows(java.io.IOException.class, () -> NativeReads.read(root, segments, shown, 8));
            assertTrue(!(refused instanceof NoFollow.StalledException), refused.toString());
            assertTrue(refused.getMessage().startsWith("Not a regular file or directory: "), refused.getMessage());
        }
        boolean secure;
        try (java.nio.file.DirectoryStream<Path> stream = Files.newDirectoryStream(root)) {
            secure = stream instanceof java.nio.file.SecureDirectoryStream;
        }
        if (!secure) {
            return;
        }
        Thread reading = Thread.currentThread();
        Thread interrupter = new Thread(() -> {
            try {
                Thread.sleep(300);
            } catch (InterruptedException stopped) {
                return;
            }
            reading.interrupt();
        });
        long start = System.nanoTime();
        interrupter.start();
        try {
            // SecureDirectoryStream opens the FIFO as a directory without O_NONBLOCK, waiting for a writer that never
            // comes; the interrupt gives up on it.
            NoFollow.StalledException stalled = assertThrows(
                    NoFollow.StalledException.class, () -> NoFollow.readBeneath(root, segments, shown, 8));
            assertTrue(stalled.getMessage().startsWith("Interrupted opening "), stalled.getMessage());
            assertTrue(Thread.currentThread().isInterrupted(), "the interrupt stays set for the caller");
            assertTrue(System.nanoTime() - start < 10_000_000_000L, "the read returned rather than waited for a writer");
        } finally {
            // The interrupt is this test's own: clear it before joining, which an interrupt would cut short, and stop the
            // interrupter if it hasn't fired, so no later test sees one.
            Thread.interrupted();
            interrupter.interrupt();
            interrupter.join();
            Thread.interrupted();
        }
    }

    @Test
    void readsThroughTheOperatingSystemsOwnNoFollowCallsFromJava22() throws Exception {
        if (!NativeReads.available()) {
            return;
        }
        Path root = Files.createTempDirectory("projections-java-native");
        Files.createDirectories(root.resolve("a/b"));
        Files.writeString(root.resolve("a/b/c.txt"), "é");
        Files.writeString(root.resolve("outside.txt"), "outside");
        Path shown = Path.of("shown");
        assertEqual("é", new String(NativeReads.read(root, List.of("a", "b", "c.txt"), shown, 8), StandardCharsets.UTF_8));
        assertThrows(java.nio.file.NoSuchFileException.class, () -> NativeReads.read(root, List.of("a", "missing"), shown, 8));
        java.io.IOException large = assertThrows(java.io.IOException.class, () -> NativeReads.read(root, List.of("a", "b", "c.txt"), shown, 1));
        assertTrue(large.getMessage().contains("exceeded 1 bytes"), large.getMessage());
        java.io.IOException directory = assertThrows(java.io.IOException.class, () -> NativeReads.read(root, List.of("a", "b"), shown, 8));
        assertEqual("Not a regular file: shown", directory.getMessage());
        if (ToolPath.windows()) {
            // A junction, which needs no privilege to create, is refused in the middle of a path as a symlink is.
            Process mklink = new ProcessBuilder("cmd", "/c", "mklink", "/J", root.resolve("a/junction").toString(),
                    root.resolve("a/b").toString()).redirectErrorStream(true).start();
            assertEqual(0, mklink.waitFor());
            java.io.IOException junction = assertThrows(
                    java.io.IOException.class, () -> NativeReads.read(root, List.of("a", "junction", "c.txt"), shown, 8));
            assertTrue(junction.getMessage().contains("junction"), junction.getMessage());
        }
        try {
            Files.createSymbolicLink(root.resolve("a/linked"), root.resolve("a/b"));
            Files.createSymbolicLink(root.resolve("a/link.txt"), root.resolve("outside.txt"));
        } catch (UnsupportedOperationException | java.io.IOException noLinks) {
            // Windows without the privilege to create symlinks: nothing to refuse.
            return;
        }
        // A link at any component is refused, never followed: in the middle of the path and at its end.
        java.io.IOException middle = assertThrows(java.io.IOException.class, () -> NativeReads.read(root, List.of("a", "linked", "c.txt"), shown, 8));
        assertTrue(middle.getMessage().contains("symlink"), middle.getMessage());
        assertThrows(java.nio.file.FileSystemException.class, () -> NativeReads.read(root, List.of("a", "link.txt"), shown, 8));
        if (fifo(root.resolve("pipe"))) {
            long start = System.nanoTime();
            java.io.IOException fifo = assertThrows(java.io.IOException.class, () -> NativeReads.read(root, List.of("pipe"), shown, 8));
            assertEqual("Not a regular file: shown", fifo.getMessage());
            assertTrue(System.nanoTime() - start < 10_000_000_000L, "a FIFO opens without waiting for a writer");
        }
    }

    @Test
    void readsInsideADirectoryEvenWhenItIsSwappedForALinkWhileHeld() throws Exception {
        if (!NativeReads.available()) {
            return;
        }
        Path root = Files.createTempDirectory("projections-java-swap");
        Path held = Files.createDirectories(root.resolve("a").resolve("x"));
        Path outside = Files.createDirectories(root.resolve("outside"));
        Files.writeString(outside.resolve("c.txt"), "outside");
        boolean windows = ToolPath.windows();
        if (!windows) {
            Files.writeString(held.resolve("c.txt"), "inside");
        }
        // Once the walk holds a/x, it is swapped for a link to outside: on Windows turned into a junction in place (it
        // can't move, held without delete sharing, but its reparse point can change), elsewhere moved and replaced.
        java.util.concurrent.atomic.AtomicBoolean swapped = new java.util.concurrent.atomic.AtomicBoolean();
        NativeReads.afterDirectory(directory -> {
            if (!directory.equals(held)) {
                return;
            }
            swapped.set(true);
            try {
                if (windows) {
                    Junctions.mountPoint(held, outside);
                } else {
                    Files.move(held, root.resolve("a").resolve("moved"));
                    Files.createSymbolicLink(held, outside);
                }
            } catch (java.io.IOException failed) {
                throw new java.io.UncheckedIOException(failed);
            }
        });
        Path shown = Path.of("shown");
        try {
            if (windows) {
                // The next open resolves c.txt inside the empty directory the walk holds, never inside outside.
                assertThrows(java.io.IOException.class, () -> NativeReads.read(root, List.of("a", "x", "c.txt"), shown, 64));
            } else {
                // The next open is relative to the directory the walk holds, wherever it moved: its own file.
                assertEqual("inside", new String(NativeReads.read(root, List.of("a", "x", "c.txt"), shown, 64), StandardCharsets.UTF_8));
            }
            assertTrue(swapped.get(), "a/x was swapped while the walk held it");
        } finally {
            NativeReads.afterDirectory(null);
        }
    }

    @Test
    void closesWhatAnAbandonedOpenOpensLate() throws Exception {
        java.util.concurrent.CountDownLatch closed = new java.util.concurrent.CountDownLatch(1);
        assertThrows(NoFollow.StalledException.class, () -> NoFollow.bounded(() -> {
            try {
                Thread.sleep(1_500);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
            return (java.io.Closeable) closed::countDown;
        }, Path.of("slow"), 1));
        assertTrue(closed.await(30, java.util.concurrent.TimeUnit.SECONDS), "the late handle is closed");
    }

    private static Extraction copy(Extraction extraction) {
        return Extraction.of(extraction.json().deepCopy());
    }
}
