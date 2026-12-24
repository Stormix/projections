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
        String scoped = scope == null ? "" : ",\"scope\":[" + scope + "]";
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
        if (NoFollow.available(root) && new ProcessBuilder("mkfifo", root.resolve("pipe").toString()).start().waitFor() == 0) {
            Files.writeString(root.resolve("listed.txt"), "");
            java.io.IOException fifo = assertThrows(java.io.IOException.class, () -> request(root, "", null).readText("pipe"));
            assertTrue(fifo.getMessage().contains("pipe"), fifo.getMessage());
        }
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
        if (!NoFollow.available(root) || new ProcessBuilder("mkfifo", root.resolve("pipe").toString()).start().waitFor() != 0) {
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
        // Opening the FIFO as a directory waits for a writer that never comes; the interrupt gives up on it.
        NoFollow.StalledException stalled = assertThrows(
                NoFollow.StalledException.class, () -> NoFollow.readBeneath(root, List.of("pipe", "a.txt"), root.resolve("pipe/a.txt"), 8));
        assertTrue(stalled.getMessage().startsWith("Interrupted opening "), stalled.getMessage());
        assertTrue(Thread.interrupted(), "the interrupt stays set for the caller");
        assertTrue(System.nanoTime() - start < 10_000_000_000L, "the read returned rather than waited for a writer");
        interrupter.join();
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
