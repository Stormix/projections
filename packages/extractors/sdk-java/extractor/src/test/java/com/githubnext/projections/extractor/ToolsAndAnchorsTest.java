package com.githubnext.projections.extractor;

import static com.githubnext.projections.extractor.TestRunner.assertEqual;
import static com.githubnext.projections.extractor.TestRunner.assertThrows;
import static com.githubnext.projections.extractor.TestRunner.assertTrue;

import com.githubnext.projections.extractor.TestRunner.Test;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

final class ToolsAndAnchorsTest {
    @Test
    void findsAToolOnARelativePathEntryWhereItRuns() throws Exception {
        Path project = Files.createTempDirectory("projections-java-sdk");
        Path tool = Files.createDirectories(project.resolve("bin")).resolve("tool.exe");
        Files.writeString(tool, "");
        assertTrue(tool.toFile().setExecutable(true), "executable");
        Map<String, String> environment = Map.of("PATH", "bin");
        assertEqual(tool.toAbsolutePath().toString(), ToolPath.resolved("tool.exe", environment, project));
        assertEqual(null, ToolPath.resolved("tool.exe", environment, project.resolve("bin")));
        // No PATH finds nothing, rather than searching this process's.
        assertEqual(null, ToolPath.resolved("tool.exe", Map.of(), project));
    }

    @Test
    void stopsAToolWhenItsThreadIsInterrupted() throws Exception {
        Request request = Request.read(String.format(ExtractorTest.REQUEST, "."));
        Thread running = Thread.currentThread();
        Thread interrupter = new Thread(() -> {
            try {
                Thread.sleep(200);
            } catch (InterruptedException stopped) {
                return;
            }
            running.interrupt();
        });
        long started = System.nanoTime();
        interrupter.start();
        ToolException stopped = assertThrows(ToolException.class, () -> request.run(ToolFixture.command("sleep", "60000")));
        assertEqual(ToolRunner.INTERRUPTED, stopped.getMessage());
        assertTrue(Thread.interrupted(), "the interrupt stays set for the caller");
        assertTrue(System.nanoTime() - started < 30_000_000_000L, "the tool stopped rather than ran its minute");
        interrupter.join();
    }

    @Test
    void writesWarningsToTheRunsStderr() {
        ByteArrayOutputStream stderr = new ByteArrayOutputStream();
        byte[] request = String.format(ExtractorTest.REQUEST, ".").getBytes(StandardCharsets.UTF_8);
        Extractor.run(
                given -> {
                    given.warn(Diagnostic.of("slow"));
                    return new Extraction();
                },
                new ByteArrayInputStream(request),
                new ByteArrayOutputStream(),
                new PrintStream(stderr, true, StandardCharsets.UTF_8),
                Summaries.SDK);
        assertTrue(stderr.toString(StandardCharsets.UTF_8).contains("warning: slow"), stderr.toString(StandardCharsets.UTF_8));
    }

    @Test
    void matchesAnchorGlobsInTheSharedGrammar() {
        assertTrue(AnchorGlob.of("src/**/*.java").matches("src/A.java"), "**/ is any folders, none included");
        assertTrue(AnchorGlob.of("src/**/*.java").matches("src/a/b/A.java"), "**/ crosses folders");
        assertTrue(!AnchorGlob.of("src/*.java").matches("src/a/A.java"), "* stays in its folder");
        assertTrue(AnchorGlob.of("src/**").matches("src/a/b"), "** is anything");
        assertTrue(AnchorGlob.of("a?.txt").matches("a\uD83D\uDE00.txt"), "? is one character, not one UTF-16 unit");
        assertTrue(!AnchorGlob.of("a?.txt").matches("a/.txt"), "? is never /");
        assertTrue(AnchorGlob.of("a+(b).txt").matches("a+(b).txt"), "everything else is itself");
    }

    @Test
    void rejectsAPathAnAnchorGlobDoesntMatchInLinearTime() {
        String glob = "*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b";
        String path = "a".repeat(20_000);
        long started = System.nanoTime();
        assertTrue(!AnchorGlob.of(glob).matches(path), "no b");
        assertTrue(System.nanoTime() - started < 5_000_000_000L, "a backtracking match would take far longer");
    }
}
