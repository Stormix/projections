package com.githubnext.projections.extractor.json;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * Reading and writing JSON with the JDK alone. The JDK has no JSON parser, so the SDK carries this one: strict, as the
 * Engine reads JSON. It reads RFC 8259 JSON and nothing else (no comments, trailing commas, {@code NaN}, leading
 * zeros or byte order mark), refuses an object that names a member twice and text that isn't UTF-8, and keeps every
 * number as it is written, so none loses precision ({@link JsonNumber}).
 */
public final class Json {
    /** How deeply arrays and objects may nest: far more than any request or extraction does. */
    static final int MAX_DEPTH = 512;

    private Json() {}

    /**
     * Reads {@code text} as one JSON value, strictly.
     *
     * @param text the JSON text
     * @return its value
     * @throws JsonParseException the text isn't JSON, or names an object's member twice
     */
    public static JsonValue parse(String text) {
        return new JsonParser(text).document();
    }

    /**
     * Reads {@code bytes}, UTF-8, as one JSON value, strictly.
     *
     * @param bytes the JSON text, as UTF-8
     * @return its value
     * @throws JsonParseException the bytes aren't UTF-8 or JSON, or name an object's member twice
     */
    public static JsonValue parse(byte[] bytes) {
        String text;
        try {
            text = StandardCharsets.UTF_8
                    .newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes))
                    .toString();
        } catch (CharacterCodingException notUtf8) {
            throw new JsonParseException("The text isn't UTF-8", notUtf8);
        }
        // A byte order mark isn't JSON: the Engine, JSON.parse and Go refuse one, so this does too.
        return parse(text);
    }

    /**
     * {@code value} as compact JSON text, escaping only what JSON requires, as JavaScript's {@code JSON.stringify}
     * writes it: a lone surrogate as a {@code \\u} escape, every other character as itself.
     *
     * @param value the value
     * @return the JSON text
     */
    public static String write(JsonValue value) {
        StringBuilder written = new StringBuilder();
        write(value, written);
        return written.toString();
    }

    /**
     * {@code value} as JSON's text writes it, appended to {@code out}.
     *
     * @param value the value
     * @param out where to write it
     */
    public static void write(JsonValue value, StringBuilder out) {
        if (value instanceof JsonObject object) {
            out.append('{');
            boolean first = true;
            for (Map.Entry<String, JsonValue> member : object.entrySet()) {
                if (!first) {
                    out.append(',');
                }
                first = false;
                quote(member.getKey(), out);
                out.append(':');
                write(member.getValue(), out);
            }
            out.append('}');
        } else if (value instanceof JsonArray array) {
            out.append('[');
            for (int index = 0; index < array.size(); index++) {
                if (index > 0) {
                    out.append(',');
                }
                write(array.get(index), out);
            }
            out.append(']');
        } else if (value instanceof JsonString string) {
            quote(string.value(), out);
        } else if (value instanceof JsonNumber number) {
            out.append(number.text());
        } else if (value instanceof JsonBoolean bool) {
            out.append(bool.value());
        } else {
            out.append("null");
        }
    }

    /**
     * {@code text} as a JSON string, as JavaScript's {@code JSON.stringify} writes it.
     *
     * @param text the text
     * @return the JSON string, quoted
     */
    public static String quote(String text) {
        StringBuilder quoted = new StringBuilder(text.length() + 2);
        quote(text, quoted);
        return quoted.toString();
    }

    private static void quote(String text, StringBuilder out) {
        out.append('"');
        for (int index = 0; index < text.length(); index++) {
            char character = text.charAt(index);
            switch (character) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (character < ' ' || lone(text, index)) {
                        String hex = Integer.toHexString(character);
                        out.append("\\u").append("0".repeat(4 - hex.length())).append(hex);
                    } else {
                        out.append(character);
                    }
                }
            }
        }
        out.append('"');
    }

    /** Whether the character at {@code index} is a surrogate without its pair. */
    private static boolean lone(String text, int index) {
        char character = text.charAt(index);
        if (Character.isHighSurrogate(character)) {
            return index + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(index + 1));
        } else if (Character.isLowSurrogate(character)) {
            return index == 0 || !Character.isHighSurrogate(text.charAt(index - 1));
        } else {
            return false;
        }
    }

    /**
     * A copy of {@code value}, every object and array in it copied too.
     *
     * @param value the value
     * @return the copy; a string, number, boolean or null itself, since those don't change
     */
    public static JsonValue deepCopy(JsonValue value) {
        if (value instanceof JsonObject object) {
            return object.deepCopy();
        } else if (value instanceof JsonArray array) {
            return array.deepCopy();
        } else {
            return value;
        }
    }

    /**
     * What {@code value} is, in JSON's terms, as the SDKs' shared messages say it: {@code null}, {@code a string},
     * {@code a number}, {@code a boolean}, {@code an array} or {@code an object}.
     *
     * @param value the value; Java's {@code null} is described as JSON's
     * @return the description
     */
    public static String described(JsonValue value) {
        if (value instanceof JsonObject) {
            return "an object";
        } else if (value instanceof JsonArray) {
            return "an array";
        } else if (value instanceof JsonString) {
            return "a string";
        } else if (value instanceof JsonNumber) {
            return "a number";
        } else if (value instanceof JsonBoolean) {
            return "a boolean";
        } else {
            return "null";
        }
    }
}
