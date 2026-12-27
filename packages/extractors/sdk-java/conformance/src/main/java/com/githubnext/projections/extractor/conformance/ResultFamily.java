package com.githubnext.projections.extractor.conformance;

import com.githubnext.projections.extractor.Contract;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Summaries;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * A result case: an extractor run as a process of its own, as {@link Extractor#run(Extractor.Extract)} runs one, on the case's request
 * naming a result file, that prints around publishing, runs its child, then fails or returns its extraction. Its
 * answer is its exit status and what it wrote to stdout; the runner reads its result.
 */
final class ResultFamily {
    /** The environment variable that hands the case to the extractor this driver runs as. */
    private static final String CASE = "PROJECTIONS_CONFORMANCE_CASE";

    /** The argument that runs this driver as the case's extractor. */
    static final String ARGUMENT = "--result";

    private ResultFamily() {}

    static JsonValue answer(JsonObject testCase) {
        String java = ProcessHandle.current().info().command().orElse("java");
        ProcessBuilder builder = new ProcessBuilder(
                java, "-cp", System.getProperty("java.class.path"), Driver.class.getName(), ARGUMENT);
        builder.environment().put(CASE, testCase.toJson());
        builder.redirectError(ProcessBuilder.Redirect.INHERIT);
        try {
            Process process = builder.start();
            try (OutputStream stdin = process.getOutputStream()) {
                stdin.write(testCase.get("stdin").toJson().getBytes(StandardCharsets.UTF_8));
            }
            String stdout = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            int exit = process.waitFor();
            return new JsonObject().with("exit", JsonNumber.of(exit)).with("stdout", stdout);
        } catch (IOException unstarted) {
            throw new UncheckedIOException(unstarted);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(interrupted);
        }
    }

    /** The case's extractor, run as this process: it exits with its status. */
    static void publishing() {
        JsonObject testCase = (JsonObject) Json.parse(System.getenv(CASE).getBytes(StandardCharsets.UTF_8));
        JsonObject print = testCase.object("print");
        int exit = Extractor.run(
                request -> {
                    if (print != null && print.string("before") != null) {
                        System.out.println(print.string("before"));
                        System.out.flush();
                    }
                    JsonObject child = testCase.object("child");
                    if (child != null) {
                        List<String> command = new ArrayList<>();
                        JsonArray parts = child.array("command");
                        for (int index = 0; index < parts.size(); index++) {
                            command.add(((JsonString) parts.get(index)).value());
                        }
                        // Its stdout is the extractor's, as a child process's is.
                        int status = new ProcessBuilder(command).inheritIO().start().waitFor();
                        if (status != 0) {
                            throw new IllegalStateException("the child exited with " + status);
                        }
                    }
                    if (testCase.string("fail") != null) {
                        throw Extractor.fail(testCase.string("fail"));
                    }
                    JsonArray entities = testCase.array("entities");
                    return Extraction.of(new JsonObject()
                            .with("protocolVersion", JsonNumber.of(Contract.PROTOCOL_VERSION))
                            .with("schema", Contract.DEFAULT_SCHEMA)
                            .with("entities", entities == null ? new JsonArray() : entities.deepCopy())
                            .with("relationships", new JsonArray()));
                },
                System.in,
                System.out,
                System.err,
                Summaries.SDK);
        if (print != null && print.string("after") != null) {
            System.out.println(print.string("after"));
            System.out.flush();
        }
        System.exit(exit);
    }
}
