package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonParseException;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.GenerationSnapshot;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * Earlier generated values, by a generated declaration's path and a {@link Basis}: the snapshot of the generation store
 * a request names. Reusing a stored value for an equal basis keeps an extraction's text byte-identical while what it
 * was generated from is unchanged. A stored value is read back as the extractor held it: each exact number as a
 * {@link com.githubnext.projections.extractor.json.JsonNumber} and each escaped key with one {@code ~} less, so
 * {@link Request#write} writes it as it was stored ("Reserved forms" in the extractions contract).
 */
public final class Generations {
    private final Map<Key, JsonValue> values;

    private Generations(Map<Key, JsonValue> values) {
        this.values = values;
    }

    /** A stored value's key: a declaration's path and a basis's digest. */
    private record Key(String path, String digest) {}

    /**
     * The snapshot {@code request} names ({@code generations.file}, JSON Lines of {@code {"path", "basis", "value"}}),
     * or an empty one: the first run, {@code --regenerate}, or a runner that keeps no store. It never fails a run over
     * the store: an unreadable snapshot is empty, and a damaged line is skipped, so its value is generated again.
     *
     * @param request the request
     * @return the snapshot
     */
    public static Generations read(Request request) {
        Objects.requireNonNull(request, "request");
        return read(request.message().generations());
    }

    /**
     * The snapshot {@code snapshot} names, read as {@link #read(Request)} reads a request's.
     *
     * @param snapshot the request's {@code generations}, or null for none
     * @return the snapshot
     */
    public static Generations read(GenerationSnapshot snapshot) {
        Map<Key, JsonValue> values = new HashMap<>();
        String file = snapshot == null ? null : snapshot.file();
        if (file == null || file.isEmpty()) {
            return new Generations(values);
        }
        for (String line : readLines(file)) {
            if (!line.isBlank()) {
                entry(line, values);
            }
        }
        return new Generations(values);
    }

    /**
     * How many values the snapshot holds.
     *
     * @return the count
     */
    public int size() {
        return values.size();
    }

    /**
     * The value the snapshot holds for a declaration's {@code path} (its pattern, {@code *} segments and all) and
     * {@code basis}, if it holds one.
     *
     * @param path the declaration's path
     * @param basis the value's basis
     * @return a copy of the stored value, which may be {@code JsonNull.NULL}; empty when there is none
     */
    public Optional<JsonValue> find(String path, Basis basis) {
        Objects.requireNonNull(path, "path");
        Objects.requireNonNull(basis, "basis");
        JsonValue stored = values.get(new Key(path, basis.digest()));
        return stored == null ? Optional.empty() : Optional.of(Json.deepCopy(stored));
    }

    /**
     * The value the snapshot holds for a declaration's {@code path} (its pattern, {@code *} segments and all) and
     * {@code basis}.
     *
     * @param path the declaration's path
     * @param basis the value's basis
     * @return a copy of the stored value, which may be {@code JsonNull.NULL}; Java's {@code null} when there is none
     */
    public JsonValue get(String path, Basis basis) {
        return find(path, basis).orElse(null);
    }

    /**
     * The stored value for {@code path} and {@code basis} when there is one; otherwise {@code produce}'s, generated
     * now.
     *
     * @param path the declaration's path
     * @param basis the value's basis
     * @param produce generates the value, called only when the snapshot holds none
     * @return the stored value, or the one generated
     */
    public JsonValue generate(String path, Basis basis, Supplier<? extends JsonValue> produce) {
        Objects.requireNonNull(produce, "produce");
        Optional<JsonValue> stored = find(path, basis);
        if (stored.isPresent()) {
            return stored.get();
        }
        return produce.get();
    }

    /** The snapshot's lines, or none when it can't be read; bytes that aren't UTF-8 read as U+FFFD, as .NET's do. */
    private static String[] readLines(String file) {
        byte[] bytes;
        try {
            bytes = Files.readAllBytes(Path.of(file));
        } catch (IOException | InvalidPathException | SecurityException unreadable) {
            return new String[0];
        }
        String text = new String(bytes, StandardCharsets.UTF_8);
        // A byte order mark isn't JSON; the store is read past one, as .NET's reader does.
        return (text.startsWith("\uFEFF") ? text.substring(1) : text).split("\n", -1);
    }

    /** Keeps the line's value under its path and basis digest when the line is an entry; otherwise skips it. */
    private static void entry(String line, Map<Key, JsonValue> values) {
        JsonValue read;
        try {
            read = Json.parse(line);
        } catch (JsonParseException damaged) {
            return;
        }
        if (read instanceof JsonObject entry
                && entry.get("path") instanceof JsonString path
                && entry.get("basis") instanceof JsonString digest
                && entry.containsKey("value")) {
            // As the extractor wrote it: the store holds what Request.write wrote ("Reserved forms").
            values.put(new Key(path.value(), digest.value()), ExactNumbers.decoded(entry.get("value")));
        }
    }
}
