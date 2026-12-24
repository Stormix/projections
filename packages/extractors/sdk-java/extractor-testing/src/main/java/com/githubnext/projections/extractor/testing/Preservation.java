package com.githubnext.projections.extractor.testing;

import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Extraction;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.function.BiPredicate;
import java.util.function.Supplier;

/**
 * The extension conformance harness: an extension builds on its built-in rather than changing what it finds. It runs the
 * built-in once and the extension twice, each a fresh extraction of the same input, and fails unless the extension keeps
 * the built-in's schema, draws a well-formed extraction (one the SDK would write, every relationship's endpoints drawn,
 * no previous ID ambiguous), draws the same one when run again, and keeps every built-in item unchanged: its kind,
 * label, data, evidence, confidence, previous IDs and endpoints. Each run's extraction is taken as JSON when it returns,
 * so items the runs share can't change it afterwards. Items compare as JSON, so neither the order of their fields nor
 * the order of the items matters.
 *
 * <pre>{@code
 * Composition composition = Preservation.compose(
 *         () -> Library.extract(request, Library.defaults()),
 *         () -> Library.extract(request, Library.defaults().after("acme/read", ownersStage)));
 * }</pre>
 */
public final class Preservation {
    private static final List<String> COLLECTIONS = List.of("entities", "relationships");

    private Preservation() {}

    /**
     * Checks that the extension {@code extend} preserves the built-in {@code builtIn}.
     *
     * @param builtIn runs the built-in afresh and returns its extraction
     * @param extend runs the extension afresh and returns its extraction; called twice
     * @return both extractions, normalized, and the IDs of the items the extension adds
     * @throws PreservationException the extension doesn't preserve the built-in
     */
    public static Composition compose(Supplier<Extraction> builtIn, Supplier<Extraction> extend) {
        return compose(builtIn, extend, null);
    }

    /**
     * Checks that the extension {@code extend} preserves the built-in {@code builtIn}, with a built-in's documented
     * exception to exact preservation.
     *
     * @param builtIn runs the built-in afresh and returns its extraction
     * @param extend runs the extension afresh and returns its extraction; called twice
     * @param equivalent whether the extension's item (the second, as JSON) is the built-in's (the first) all the same,
     *     for a built-in that documents a narrow exception; null to keep an item only unchanged
     * @return both extractions, normalized, and the IDs of the items the extension adds
     * @throws PreservationException the extension doesn't preserve the built-in
     */
    public static Composition compose(
            Supplier<Extraction> builtIn, Supplier<Extraction> extend, BiPredicate<JsonObject, JsonObject> equivalent) {
        Objects.requireNonNull(builtIn, "builtIn");
        Objects.requireNonNull(extend, "extend");
        // Each result is kept as JSON before the next run, so items they share can't change what was drawn.
        JsonObject before = snapshot(builtIn.get());
        JsonObject extended = snapshot(extend.get());
        if (!Objects.equals(before.get("schema"), extended.get("schema"))) {
            throw new PreservationException(Messages.EXTENSION_CHANGED_SCHEMA);
        }
        JsonObject again = snapshot(extend.get());
        JsonObject built = wellFormed(before);
        JsonObject extension = wellFormed(extended);
        if (!wellFormed(again).equals(extension)) {
            throw new PreservationException(Messages.EXTENSION_NOT_DETERMINISTIC);
        }
        Set<String> existing = new HashSet<>();
        for (String collection : COLLECTIONS) {
            Map<String, JsonObject> after = new HashMap<>();
            items(extension, collection).forEach(item -> after.put(id(item), item));
            for (JsonObject item : items(built, collection)) {
                String id = id(item);
                existing.add(id);
                JsonObject found = after.get(id);
                if (found == null) {
                    throw new PreservationException(Messages.EXTENSION_LOST_ITEM.replace("{id}", id));
                }
                if (!kept(item, found, equivalent)) {
                    throw new PreservationException(Messages.EXTENSION_CHANGED_ITEM.replace("{id}", id));
                }
            }
        }
        List<String> added = new ArrayList<>();
        for (String collection : COLLECTIONS) {
            items(extension, collection).stream().map(Preservation::id).filter(id -> !existing.contains(id)).forEach(added::add);
        }
        added.sort(Comparator.naturalOrder());
        return new Composition(Extraction.of(built), Extraction.of(extension), added);
    }

    private static boolean kept(JsonObject before, JsonObject after, BiPredicate<JsonObject, JsonObject> equivalent) {
        return before.equals(after) || (equivalent != null && equivalent.test(before.deepCopy(), after.deepCopy()));
    }

    /**
     * {@code extraction} as JSON, as it was when its run returned, once it is one the SDK would write: normalized as
     * {@link Extractor#normalize} does, on a copy.
     */
    private static JsonObject snapshot(Extraction extraction) {
        Objects.requireNonNull(extraction, "an extraction");
        try {
            return Extractor.normalize(Extraction.of(extraction.json().deepCopy())).json();
        } catch (IllegalArgumentException malformed) {
            throw new PreservationException(malformed.getMessage(), malformed);
        }
    }

    /**
     * {@code snapshot}, once it is well formed: its relationships' endpoints drawn and its previous IDs unambiguous.
     * {@link Extractor#normalize} has listed its items in order of ID and refused a shared one.
     */
    private static JsonObject wellFormed(JsonObject snapshot) {
        Set<String> entities = new HashSet<>();
        items(snapshot, "entities").forEach(entity -> entities.add(id(entity)));
        for (JsonObject relationship : items(snapshot, "relationships")) {
            if (!entities.contains(relationship.string("from")) || !entities.contains(relationship.string("to"))) {
                throw new PreservationException("The relationship " + Json.quote(id(relationship))
                        + " has an endpoint the extraction doesn't draw");
            }
        }
        Set<String> current = new HashSet<>(entities);
        items(snapshot, "relationships").forEach(relationship -> current.add(id(relationship)));
        checkPreviousIds(snapshot, current);
        return snapshot;
    }

    /**
     * Fails for a previous ID {@code extraction} can't mean: one of its {@code current} IDs, one an item claims twice,
     * or one both an entity and a relationship claim. Items of one collection may claim one previous ID, a split.
     */
    private static void checkPreviousIds(JsonObject extraction, Set<String> current) {
        Map<String, String> claims = new HashMap<>();
        for (String collection : COLLECTIONS) {
            for (JsonObject item : items(extraction, collection)) {
                Set<String> own = new HashSet<>();
                for (String id : previousIds(item)) {
                    String claimed = claims.get(id);
                    if (current.contains(id) || !own.add(id) || (claimed != null && !claimed.equals(collection))) {
                        throw new PreservationException(
                                Messages.EXTENSION_AMBIGUOUS_PREVIOUS_ID.replace("{id}", Json.quote(id)));
                    }
                    claims.put(id, collection);
                }
            }
        }
    }

    /** {@code item}'s previous IDs, failing, as the Engine does, unless they are a list of nonblank IDs. */
    private static List<String> previousIds(JsonObject item) {
        JsonValue given = item.get("previousIds");
        List<String> ids = new ArrayList<>();
        if (given == null) {
            return ids;
        }
        boolean ok = given instanceof JsonArray;
        for (JsonValue each : ok ? (JsonArray) given : new JsonArray()) {
            ok &= each instanceof JsonString text && !blank(text.value());
            ids.add(each instanceof JsonString text ? text.value() : "");
        }
        if (!ok) {
            throw new PreservationException(
                    "The item " + Json.quote(id(item)) + " has previousIds that aren't a list of nonblank IDs");
        }
        return ids;
    }

    /** Whether {@code text} is only white space as the Engine's Rust trims it: Unicode's White_Space, no more. */
    private static boolean blank(String text) {
        return text.chars().allMatch(character -> (character >= '\t' && character <= '\r') || character == ' '
                || character == 0x85 || character == 0xA0 || character == 0x1680 || (character >= 0x2000 && character <= 0x200A)
                || character == 0x2028 || character == 0x2029 || character == 0x202F || character == 0x205F
                || character == 0x3000);
    }

    private static List<JsonObject> items(JsonObject extraction, String collection) {
        List<JsonObject> items = new ArrayList<>();
        JsonArray array = extraction.array(collection);
        for (JsonValue item : array == null ? new JsonArray() : array) {
            items.add((JsonObject) item);
        }
        return items;
    }

    private static String id(JsonObject item) {
        return item.string("id");
    }
}
