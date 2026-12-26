package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.ExtractorFailedException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.function.Predicate;

/**
 * The built-in's inputs, read once from the definition ({@link #read(JsonObject)}): the files stage takes the
 * selections
 * and exclusions ({@link JpaSchema#files}), the schema stage the naming ({@link JpaSchema#schemaStage}); with a
 * snapshot, {@link JpaSchema#extract} reads the pre-exported schema instead. The only class that reads the inputs, so
 * no
 * stage reads them while it runs; the checks here are the ones the files stage and {@link JpaSchema#select} make too,
 * so a value given by hand is checked as its input is.
 *
 * @param snapshot {@code inputs.snapshot}: a pre-exported schema, read in place of the sources; null reads the sources
 * @param sources {@code inputs.sources} as written (a single string is a list of one): the files, folders or globs to
 *     scan; null discovers every {@code .java} and {@code .kt} file outside test sources
 * @param exclude {@code inputs.exclude}: globs of sources to leave out
 * @param naming {@code inputs.naming}'s physical naming strategy
 */
public record JpaSchemaOptions(String snapshot, List<String> sources, List<String> exclude, Naming naming) {
    /** What {@code inputs.sources} and each of its selections are called in messages. */
    private static final String SOURCES = "JPA sources";
    /** What {@code inputs.exclude} and each of its globs are called in messages. */
    private static final String EXCLUDE = "JPA exclude";

    private static final String INVALID_SNAPSHOT =
            "inputs.snapshot isn't a file: set it to the schema snapshot's path, relative to the project";
    /** The summary of an {@code inputs.sources} that isn't a list of selections. */
    static final String INVALID_SOURCES =
            "inputs.sources isn't a list of sources: set it to Java or Kotlin files, folders or globs";
    /** The summary of an {@code inputs.exclude} that isn't a list of globs. */
    private static final String INVALID_EXCLUDE =
            "inputs.exclude isn't a list of globs: set it to globs of the sources to leave out";

    /**
     * The options as given, the lists copied.
     *
     * @param snapshot {@code inputs.snapshot}, or null
     * @param sources {@code inputs.sources}, or null to discover the sources
     * @param exclude {@code inputs.exclude}; null for none
     * @param naming the physical naming strategy
     */
    public JpaSchemaOptions {
        sources = sources == null ? null : List.copyOf(sources);
        exclude = exclude == null ? List.of() : List.copyOf(exclude);
        Objects.requireNonNull(naming, "naming");
    }

    /**
     * The options of a definition without inputs: every source outside test sources discovered, and JPA's names kept.
     *
     * @return the options
     */
    public static JpaSchemaOptions defaults() {
        return new JpaSchemaOptions(null, null, List.of(), Naming.jpa());
    }

    /**
     * The inputs of the definition {@code request} runs, as {@link #read(JsonObject)} reads them.
     *
     * @param request the request
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static JpaSchemaOptions read(Request request) {
        return fromInputs(request.inputs());
    }

    /**
     * The inputs of {@code definition}, failing as the built-in does on an invalid one: {@code inputs.naming},
     * {@code inputs.exclude}, then {@code inputs.sources}. With {@code inputs.snapshot} the others aren't read.
     *
     * @param definition the projection's definition, with its {@code inputs}
     * @return the options
     * @throws ExtractorFailedException an input is invalid, saying which and how
     */
    public static JpaSchemaOptions read(JsonObject definition) {
        JsonObject inputs = definition.object("inputs");
        return fromInputs(inputs == null ? new JsonObject() : inputs);
    }

    private static JpaSchemaOptions fromInputs(JsonObject inputs) {
        if (inputs.containsKey("snapshot")) {
            String snapshot = checked(INVALID_SNAPSHOT, () -> InputValues.input(inputs, "snapshot", null));
            return new JpaSchemaOptions(snapshot, null, List.of(), Naming.jpa());
        }
        Naming naming = Naming.fromInput(inputs.get("naming"));
        List<String> exclude = inputs.containsKey("exclude")
                ? checked(INVALID_EXCLUDE, () -> InputValues.strings(inputs.get("exclude"), EXCLUDE))
                : List.of();
        checkExclude(exclude);
        List<String> sources = null;
        JsonValue selected = inputs.get("sources");
        if (selected instanceof JsonString selection) {
            sources = List.of(selection.value());
        } else if (selected != null) {
            sources = checked(INVALID_SOURCES, () -> InputValues.strings(selected, SOURCES));
        }
        if (sources != null) {
            checkSources(sources);
        }
        return new JpaSchemaOptions(null, sources, exclude, naming);
    }

    /**
     * That {@code exclude} are what {@code inputs.exclude} must be, each a nonempty string without NULs that is a glob:
     * whether a source is one they leave out. {@link JpaSchema#select} and the files stage check them so too.
     */
    static Predicate<String> checkExclude(List<String> exclude) {
        List<Glob> patterns = new ArrayList<>();
        for (String glob : checked(INVALID_EXCLUDE, () -> InputValues.strings(JsonArray.ofStrings(exclude), EXCLUDE))) {
            patterns.add(Glob.of(glob));
        }
        return file -> patterns.stream().anyMatch(pattern -> pattern.matches(file));
    }

    /**
     * That {@code sources} are what {@code inputs.sources} must be: at least one selection, each a nonempty string
     * without NULs. {@link JpaSchema#select} and the files stage check them so too.
     */
    static void checkSources(List<String> sources) {
        for (String selection : sources) {
            checked(INVALID_SOURCES, () -> InputValues.text(JsonString.of(selection), SOURCES));
        }
        if (sources.isEmpty()) {
            throw Extractor.fail(
                    INVALID_SOURCES, Diagnostic.of("inputs.sources must name at least one file, folder or glob"));
        }
    }

    /** What {@code read} answers, or the failure for {@code summary} whose first error is why it couldn't. */
    private static <T> T checked(String summary, Read<T> read) {
        try {
            return read.read();
        } catch (IllegalArgumentException invalid) {
            throw Extractor.fail(summary, Diagnostic.of(invalid.getMessage()));
        }
    }

    /** A read of an input value that fails with an {@link IllegalArgumentException} saying what it must be. */
    @FunctionalInterface
    private interface Read<T> {
        T read();
    }
}
