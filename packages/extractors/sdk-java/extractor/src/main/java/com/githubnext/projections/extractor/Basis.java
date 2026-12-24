package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.AbstractMap.SimpleImmutableEntry;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * What a generated value was generated from (docs/design/generated-values.md): named parts, each a nonempty string of
 * at most {@link Contract#MAX_BASIS_PART_BYTES} bytes. Store a basis in the item's data beside the value
 * ({@link #json()}), and declare it with a {@code Volatile} whose {@code generated} is true and whose {@code basis}
 * points at it.
 *
 * @param parts the parts, by name, in their order: the hashed ones {@code sha256:} and a lowercase hex digest, and the
 *     verbatim ones as written
 */
public record Basis(Map<String, String> parts) {
    /** The part kept verbatim unless {@code verbatim} names others: the model, so a change says which replaced which. */
    private static final String MODEL = "model";

    /** A part name's longest length: a letter, then up to 63 letters, digits, {@code _} or {@code -}. */
    private static final int MAX_PART_NAME_LENGTH = 64;


    /**
     * A basis of {@code parts} as they are, such as one read back from an item's data.
     *
     * @param parts the parts, by name, none of them null; kept in their order, unmodifiable
     */
    public Basis {
        Objects.requireNonNull(parts, "parts");
        LinkedHashMap<String, String> copied = new LinkedHashMap<>();
        parts.forEach((name, value) ->
                copied.put(Objects.requireNonNull(name, "name"), Objects.requireNonNull(value, "value")));
        parts = Collections.unmodifiableMap(copied);
    }

    /**
     * A basis from text parts: each hashed as its UTF-8 bytes ({@code sha256:} and the lowercase hex digest), except
     * {@code model}, kept as written so a change can say which model replaced which. Put in the source the model read,
     * the prompt and, when a model change should count, the pinned model ID; never seeds, timestamps or credentials.
     *
     * @param parts the parts, 1 to {@link Contract#MAX_BASIS_PARTS}, each named by a letter, then up to 63 letters,
     *     digits, {@code _} or {@code -}
     * @return the basis, its parts in the order given
     * @throws IllegalArgumentException there are too few or too many parts, a name isn't a part name, or {@code model}
     *     isn't a short enough nonempty string
     */
    public static Basis of(Map<String, String> parts) {
        return of(parts, null);
    }

    /**
     * A basis from text parts: each hashed as its UTF-8 bytes, except those named in {@code verbatim}, kept as written.
     *
     * @param parts the parts, 1 to {@link Contract#MAX_BASIS_PARTS}, each named by a letter, then up to 63 letters,
     *     digits, {@code _} or {@code -}
     * @param verbatim the parts kept as written, each a nonempty string of at most
     *     {@link Contract#MAX_BASIS_PART_BYTES} UTF-8 bytes: {@code model} when null, and none when empty
     * @return the basis, its parts in the order given
     * @throws IllegalArgumentException there are too few or too many parts, a name isn't a part name, or a verbatim
     *     part isn't a short enough nonempty string
     */
    public static Basis of(Map<String, String> parts, Collection<String> verbatim) {
        Objects.requireNonNull(parts, "parts");
        List<Map.Entry<String, JsonValue>> values = new ArrayList<>(parts.size());
        parts.forEach((name, value) ->
                values.add(new SimpleImmutableEntry<>(name, value == null ? JsonNull.NULL : JsonString.of(value))));
        return make(values, parts.size(), verbatim);
    }

    /**
     * A basis from parts that may be any JSON: each hashed, a string as its UTF-8 bytes and anything else as its
     * {@link CanonicalJson}, except {@code model}, kept as written. Put in the source the model read, the prompt (with
     * its examples and parameters) and, when a model change should count, the pinned model ID; never seeds, timestamps
     * or credentials.
     *
     * @param parts the parts, 1 to {@link Contract#MAX_BASIS_PARTS}, each named by a letter, then up to 63 letters,
     *     digits, {@code _} or {@code -}
     * @return the basis, its parts in the order given
     * @throws IllegalArgumentException there are too few or too many parts, a name isn't a part name, {@code model}
     *     isn't a short enough nonempty string, or a part holds a number that isn't finite
     */
    public static Basis of(JsonObject parts) {
        return of(parts, null);
    }

    /**
     * A basis from parts that may be any JSON: each hashed, a string as its UTF-8 bytes and anything else as its
     * {@link CanonicalJson}, except those named in {@code verbatim}, kept as written.
     *
     * @param parts the parts, 1 to {@link Contract#MAX_BASIS_PARTS}, each named by a letter, then up to 63 letters,
     *     digits, {@code _} or {@code -}
     * @param verbatim the parts kept as written, each a nonempty string of at most
     *     {@link Contract#MAX_BASIS_PART_BYTES} UTF-8 bytes: {@code model} when null, and none when empty
     * @return the basis, its parts in the order given
     * @throws IllegalArgumentException there are too few or too many parts, a name isn't a part name, a verbatim part
     *     isn't a short enough nonempty string, or a part holds a number that isn't finite
     */
    public static Basis of(JsonObject parts, Collection<String> verbatim) {
        Objects.requireNonNull(parts, "parts");
        return make(new ArrayList<>(parts.entrySet()), parts.size(), verbatim);
    }

    /**
     * The basis's digest: {@code sha256:} over its canonical JSON. With a generated declaration's path, the key the
     * generation store keeps a value under.
     *
     * @return the digest
     */
    public String digest() {
        return sha256(CanonicalJson.write(json()));
    }

    /**
     * The basis as a new JSON object, its parts in their order, to store in an item's data.
     *
     * @return the object
     */
    public JsonObject json() {
        JsonObject json = new JsonObject();
        parts.forEach(json::with);
        return json;
    }

    /** {@code sha256:} and the lowercase hex SHA-256 of {@code text}'s UTF-8 bytes, a lone surrogate as U+FFFD's. */
    static String sha256(String text) {
        try {
            return "sha256:" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(utf8(text)));
        } catch (NoSuchAlgorithmException missing) {
            throw new IllegalStateException("Every Java platform has SHA-256", missing);
        }
    }

    private static Basis make(List<Map.Entry<String, JsonValue>> parts, int count, Collection<String> verbatim) {
        if (count == 0 || count > Contract.MAX_BASIS_PARTS) {
            throw new IllegalArgumentException(Words.say(
                    Messages.BASIS_PART_COUNT,
                    "maxBasisParts", Words.number(Contract.MAX_BASIS_PARTS),
                    "count", Words.number(count)));
        }
        Set<String> kept = new HashSet<>(verbatim == null ? List.of(MODEL) : verbatim);
        LinkedHashMap<String, String> basis = new LinkedHashMap<>();
        for (Map.Entry<String, JsonValue> part : parts) {
            String name = part.getKey();
            if (!isPartName(name)) {
                throw new IllegalArgumentException(Words.say(Messages.BASIS_PART_NAME, "name", Words.quoted(name)));
            }
            basis.put(name, kept.contains(name) ? verbatim(name, part.getValue()) : hashed(part.getValue()));
        }
        return new Basis(basis);
    }

    private static boolean isPartName(String name) {
        if (name == null || name.isEmpty() || name.length() > MAX_PART_NAME_LENGTH || !isAsciiLetter(name.charAt(0))) {
            return false;
        }
        for (int index = 1; index < name.length(); index++) {
            char character = name.charAt(index);
            boolean digit = character >= '0' && character <= '9';
            if (!isAsciiLetter(character) && !digit && character != '_' && character != '-') {
                return false;
            }
        }
        return true;
    }

    private static boolean isAsciiLetter(char character) {
        return (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z');
    }

    private static String verbatim(String name, JsonValue value) {
        if (value instanceof JsonString text
                && !text.value().isEmpty()
                && utf8(text.value()).length <= Contract.MAX_BASIS_PART_BYTES) {
            return text.value();
        }
        throw new IllegalArgumentException(Words.say(
                Messages.BASIS_VERBATIM_PART,
                "name", name,
                "maxBasisPartBytes", Words.number(Contract.MAX_BASIS_PART_BYTES)));
    }

    private static String hashed(JsonValue value) {
        if (value instanceof JsonString text) {
            return sha256(text.value());
        }
        return sha256(CanonicalJson.write(value));
    }

    /** {@code text}'s UTF-8 bytes, a lone surrogate as U+FFFD's, as .NET and JavaScript encode it. */
    private static byte[] utf8(String text) {
        StringBuilder replaced = null;
        for (int index = 0; index < text.length(); index++) {
            char character = text.charAt(index);
            boolean paired = Character.isHighSurrogate(character)
                    && index + 1 < text.length()
                    && Character.isLowSurrogate(text.charAt(index + 1));
            if (paired) {
                if (replaced != null) {
                    replaced.append(character).append(text.charAt(index + 1));
                }
                index++;
            } else if (Character.isSurrogate(character)) {
                if (replaced == null) {
                    replaced = new StringBuilder(text.length()).append(text, 0, index);
                }
                replaced.append('\uFFFD');
            } else if (replaced != null) {
                replaced.append(character);
            }
        }
        return (replaced == null ? text : replaced.toString()).getBytes(StandardCharsets.UTF_8);
    }
}
