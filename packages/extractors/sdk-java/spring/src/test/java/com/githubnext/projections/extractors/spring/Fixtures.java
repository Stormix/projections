package com.githubnext.projections.extractors.spring;

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.Summaries;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonValue;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.PrintStream;
import java.io.UncheckedIOException;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** The library's test fixtures ({@code src/test/resources/fixtures}) and how the tests run an extractor over them. */
public final class Fixtures {
    private Fixtures() {}

    /**
     * The fixtures' directory.
     *
     * @return its path
     */
    public static Path directory() {
        try {
            return Path.of(Fixtures.class.getResource("/fixtures/cases.json").toURI()).getParent();
        } catch (URISyntaxException unexpected) {
            throw new IllegalStateException(unexpected);
        }
    }

    /**
     * The fixture file {@code relative} as JSON.
     *
     * @param relative its path in the fixtures' directory
     * @return its JSON
     */
    public static JsonValue json(String relative) {
        return Json.parse(text(relative));
    }

    /**
     * The fixture file {@code relative}'s text.
     *
     * @param relative its path in the fixtures' directory
     * @return its text
     */
    public static String text(String relative) {
        try {
            return Files.readString(directory().resolve(relative));
        } catch (IOException unreadable) {
            throw new UncheckedIOException(unreadable);
        }
    }

    /**
     * The bean model {@code models/<file>}, read afresh.
     *
     * @param file its file name
     * @return the model
     */
    public static BeanModel model(String file) {
        return BeanModel.of((JsonObject) json("models/" + file));
    }

    /**
     * A source that reads {@code models/<file>} once the revision has the project the options name, as the helper runs
     * the application once it has.
     *
     * @param file the model's file name
     * @return the source
     */
    public static BeanModelSource source(String file) {
        return (request, options) -> request.subjectExists(options.project()) ? model(file) : null;
    }

    /**
     * The request of a {@code spring-di} definition {@code beans} with {@code inputs}, examining a materialized copy of
     * the fixtures' {@code revision}.
     *
     * @param inputs the definition's inputs
     * @param trusted whether the run is trusted
     * @return the request's JSON
     */
    public static String request(JsonValue inputs, boolean trusted) {
        return request(inputs, trusted, directory().resolve("revision"));
    }

    /**
     * The request of a {@code spring-di} definition {@code beans} with {@code inputs}, examining a materialized copy of
     * the revision at {@code revision}.
     *
     * @param inputs the definition's inputs
     * @param trusted whether the run is trusted
     * @param revision the revision's directory
     * @return the request's JSON
     */
    public static String request(JsonValue inputs, boolean trusted, Path revision) {
        String root = Json.quote(revision.toString());
        return "{\"protocolVersion\":0,\"projection\":{\"id\":\"beans\",\"definition\":"
                + "{\"id\":\"beans\",\"extractor\":\"spring-di\",\"inputs\":" + Json.write(inputs) + "}},"
                + "\"repository\":{\"mode\":\"materialized\",\"root\":" + root + ",\"checkout\":" + root + ","
                + "\"revision\":{\"kind\":\"working-tree\",\"ref\":\"working-tree\","
                + "\"commit\":\"0000000000000000000000000000000000000000\",\"dirty\":false}},"
                + "\"capabilities\":{\"trusted\":" + trusted + ",\"network\":false}}";
    }

    /**
     * Why the SDK refuses to read the revision's files on this platform, or null where it reads them. Without a
     * directory walk that never follows a link ({@code SecureDirectoryStream}: Windows, and macOS before Java 24), it
     * refuses every read rather than risk reading outside the revision; its own tests assert that refusal there.
     *
     * @return the refusal's message, or null
     */
    public static String readsRefused() {
        try {
            Request.read(request(new JsonObject(), true)).readBytes("spring.json");
            return null;
        } catch (IOException refused) {
            if (String.valueOf(refused.getMessage()).contains("SecureDirectoryStream")) {
                return refused.getMessage();
            }
            throw new UncheckedIOException(refused);
        }
    }

    /**
     * What {@code extract} writes on stdout for {@code request}, as the extractor process does.
     *
     * @param extract the extractor
     * @param request the request's JSON
     * @return its stdout
     */
    public static String run(Extractor.Extract extract, String request) {
        ByteArrayOutputStream stdout = new ByteArrayOutputStream();
        PrintStream stderr = new PrintStream(new ByteArrayOutputStream(), true, StandardCharsets.UTF_8);
        Extractor.run(
                extract, new ByteArrayInputStream(request.getBytes(StandardCharsets.UTF_8)), stdout, stderr, Summaries.SDK);
        return stdout.toString(StandardCharsets.UTF_8);
    }
}
