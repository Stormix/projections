package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonNull;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;

/**
 * A message about the examined revision, located where the extractor knows where: the file (relative to the project,
 * {@code /}-separated), the line and column (from 1) in it, and the tool's code for it ({@code TS2353},
 * {@code CS0246}). Make one with {@link #of(String)} and add what you know:
 * {@code Diagnostic.of("Unused export").at("src/a.ts", 3).withCode("W1")}.
 *
 * @param message what happened, in a sentence
 * @param path the file it is about, relative to the project and {@code /}-separated; null when none
 * @param line the line in {@code path}, from 1; null when not known
 * @param column the column on {@code line}, from 1; null when not known
 * @param code the tool's code for it; null when none
 */
public record Diagnostic(String message, String path, Long line, Long column, String code) {
    /**
     * A diagnostic of {@code message} alone.
     *
     * @param message what happened
     * @return the diagnostic
     */
    public static Diagnostic of(String message) {
        return new Diagnostic(message, null, null, null, null);
    }

    /**
     * This diagnostic about {@code path}.
     *
     * @param path the file, relative to the project and {@code /}-separated
     * @return the diagnostic
     */
    public Diagnostic at(String path) {
        return new Diagnostic(message, path, line, column, code);
    }

    /**
     * This diagnostic about {@code line} of {@code path}.
     *
     * @param path the file, relative to the project and {@code /}-separated
     * @param line the line, from 1
     * @return the diagnostic
     */
    public Diagnostic at(String path, long line) {
        return new Diagnostic(message, path, line, column, code);
    }

    /**
     * This diagnostic about {@code column} of {@code line} of {@code path}.
     *
     * @param path the file, relative to the project and {@code /}-separated
     * @param line the line, from 1
     * @param column the column, from 1
     * @return the diagnostic
     */
    public Diagnostic at(String path, long line, long column) {
        return new Diagnostic(message, path, line, column, code);
    }

    /**
     * This diagnostic with the tool's code for it.
     *
     * @param code the code
     * @return the diagnostic
     */
    public Diagnostic withCode(String code) {
        return new Diagnostic(message, path, line, column, code);
    }

    /**
     * The diagnostic a JSON value describes: a string is a message alone; an object has a {@code message}, and may have
     * a {@code path}, {@code line}, {@code column} and {@code code}.
     *
     * @param value the JSON
     * @return the diagnostic, unchecked: {@link Request#warn} and {@link Extractor#fail} check it
     * @throws IllegalArgumentException the value is neither, or a field isn't what it must be
     */
    public static Diagnostic fromJson(JsonValue value) {
        String label = "A diagnostic";
        if (value instanceof JsonString string) {
            return of(string.value());
        }
        if (!(value instanceof JsonObject object)) {
            throw new IllegalArgumentException(
                    Words.say(Messages.DIAGNOSTIC_NOT_OBJECT, "label", label, "kind", Json.described(value)));
        }
        return new Diagnostic(
                text(object, "message", label),
                text(object, "path", label),
                whole(object, "line", label),
                whole(object, "column", label),
                text(object, "code", label));
    }

    private static String text(JsonObject object, String field, String label) {
        JsonValue value = object.get(field);
        if (value == null || value == JsonNull.NULL) {
            return null;
        } else if (value instanceof JsonString string) {
            return string.value();
        } else {
            throw new IllegalArgumentException(Words.say(
                    Messages.DIAGNOSTIC_FIELD_NOT_STRING, "label", label, "field", field, "value", Words.quoted(value)));
        }
    }

    private static Long whole(JsonObject object, String field, String label) {
        JsonValue value = object.get(field);
        if (value == null || value == JsonNull.NULL) {
            return null;
        } else if (value instanceof JsonNumber number && number.isLong()) {
            return number.longValue();
        } else {
            throw new IllegalArgumentException(Words.say(
                    Messages.DIAGNOSTIC_FIELD_NOT_POSITIVE, "label", label, "field", field, "value", Words.quoted(value)));
        }
    }

    /**
     * The diagnostic as the protocol writes it: its message, and each of its other fields it has.
     *
     * @return the JSON
     */
    public JsonObject toJson() {
        JsonObject json = new JsonObject().with("message", message);
        if (path != null) {
            json.with("path", path);
        }
        if (line != null) {
            json.with("line", JsonNumber.of(line));
        }
        if (column != null) {
            json.with("column", JsonNumber.of(column));
        }
        if (code != null) {
            json.with("code", code);
        }
        return json;
    }

    /** {@code src/app.ts:924 TS2353: Object literal …}: its location, its code and its message, as much as it has. */
    @Override
    public String toString() {
        String location = location();
        if (location != null && code != null) {
            return location + " " + code + ": " + message;
        } else if (location != null) {
            return location + ": " + message;
        } else if (code != null) {
            return code + ": " + message;
        } else {
            return message;
        }
    }

    /** This diagnostic, checked as {@code label} ({@code A warning}) says: a message, and positions from 1. */
    Diagnostic checked(String label) {
        if (message == null || message.isBlank()) {
            throw new IllegalArgumentException(
                    Words.say(Messages.DIAGNOSTIC_NEEDS_MESSAGE, "label", label, "message", Words.quoted(message)));
        }
        position(label, "line", line);
        position(label, "column", column);
        return this;
    }

    private static void position(String label, String field, Long value) {
        if (value != null && value < 1) {
            throw new IllegalArgumentException(Words.say(
                    Messages.DIAGNOSTIC_FIELD_NOT_POSITIVE, "label", label, "field", field, "value", Long.toString(value)));
        }
    }

    private String location() {
        if (path == null) {
            return null;
        } else if (line == null) {
            return path;
        } else if (column == null) {
            return path + ":" + line;
        } else {
            return path + ":" + line + ":" + column;
        }
    }
}
