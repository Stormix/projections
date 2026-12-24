package com.githubnext.projections.extractor.json;

/**
 * A recursive-descent reader of one JSON document, strictly: RFC 8259 and nothing else, an object that names a member
 * twice refused, arrays and objects nested at most {@link Json#MAX_DEPTH} deep, and every number kept as written.
 */
final class JsonParser {
    private final String text;
    private int at;

    JsonParser(String text) {
        this.text = text;
    }

    JsonValue document() {
        space();
        JsonValue value = value(0);
        space();
        if (at < text.length()) {
            throw unexpected();
        }
        return value;
    }

    private JsonValue value(int depth) {
        if (at >= text.length()) {
            throw new JsonParseException("Unexpected end of JSON input");
        }
        char character = text.charAt(at);
        switch (character) {
            case '{':
                return object(depth + 1);
            case '[':
                return array(depth + 1);
            case '"':
                return JsonString.of(string());
            case 't':
                literal("true");
                return JsonBoolean.TRUE;
            case 'f':
                literal("false");
                return JsonBoolean.FALSE;
            case 'n':
                literal("null");
                return JsonNull.NULL;
            default:
                if (character == '-' || (character >= '0' && character <= '9')) {
                    return number();
                }
                throw unexpected();
        }
    }

    private JsonObject object(int depth) {
        nested(depth);
        at++;
        JsonObject object = new JsonObject();
        space();
        if (peek() == '}') {
            at++;
            return object;
        }
        while (true) {
            space();
            if (peek() != '"') {
                throw unexpected();
            }
            int start = at;
            String name = string();
            if (object.containsKey(name)) {
                throw new JsonParseException("Duplicate member " + Json.quote(name) + " in an object at position " + start);
            }
            space();
            expect(':');
            space();
            object.put(name, value(depth));
            space();
            if (peek() == ',') {
                at++;
            } else {
                expect('}');
                return object;
            }
        }
    }

    private JsonArray array(int depth) {
        nested(depth);
        at++;
        JsonArray array = new JsonArray();
        space();
        if (peek() == ']') {
            at++;
            return array;
        }
        while (true) {
            space();
            array.add(value(depth));
            space();
            if (peek() == ',') {
                at++;
            } else {
                expect(']');
                return array;
            }
        }
    }

    private void nested(int depth) {
        if (depth > Json.MAX_DEPTH) {
            throw new JsonParseException("JSON nested more than " + Json.MAX_DEPTH + " deep at position " + at);
        }
    }

    private String string() {
        at++;
        StringBuilder value = new StringBuilder();
        while (true) {
            if (at >= text.length()) {
                throw new JsonParseException("Unterminated string in JSON at position " + at);
            }
            char character = text.charAt(at++);
            if (character == '"') {
                return value.toString();
            } else if (character == '\\') {
                escape(value);
            } else if (character < ' ') {
                at--;
                throw new JsonParseException("Bad control character in string literal in JSON at position " + at);
            } else {
                value.append(character);
            }
        }
    }

    private void escape(StringBuilder value) {
        if (at >= text.length()) {
            throw new JsonParseException("Unterminated string in JSON at position " + at);
        }
        char escaped = text.charAt(at++);
        switch (escaped) {
            case '"' -> value.append('"');
            case '\\' -> value.append('\\');
            case '/' -> value.append('/');
            case 'b' -> value.append('\b');
            case 'f' -> value.append('\f');
            case 'n' -> value.append('\n');
            case 'r' -> value.append('\r');
            case 't' -> value.append('\t');
            case 'u' -> value.append(unicode());
            default -> {
                at--;
                throw new JsonParseException("Bad escaped character in JSON at position " + at);
            }
        }
    }

    private char unicode() {
        if (at + 4 > text.length()) {
            throw new JsonParseException("Bad Unicode escape in JSON at position " + at);
        }
        int code = 0;
        for (int index = 0; index < 4; index++) {
            char hex = text.charAt(at + index);
            // ASCII hex digits alone: Character.digit would take other scripts' digits too.
            int digit = hex < 0x80 ? Character.digit(hex, 16) : -1;
            if (digit < 0) {
                throw new JsonParseException("Bad Unicode escape in JSON at position " + (at + index));
            }
            code = code * 16 + digit;
        }
        at += 4;
        return (char) code;
    }

    private JsonNumber number() {
        int start = at;
        if (peek() == '-') {
            at++;
        }
        if (peek() == '0') {
            at++;
        } else if (digit()) {
            digits();
        } else {
            throw unexpected();
        }
        if (peek() == '.') {
            at++;
            if (!digit()) {
                throw unexpected();
            }
            digits();
        }
        if (peek() == 'e' || peek() == 'E') {
            at++;
            if (peek() == '+' || peek() == '-') {
                at++;
            }
            if (!digit()) {
                throw unexpected();
            }
            digits();
        }
        return JsonNumber.parsed(text.substring(start, at));
    }

    private boolean digit() {
        char character = peek();
        return character >= '0' && character <= '9';
    }

    private void digits() {
        while (digit()) {
            at++;
        }
    }

    private void literal(String word) {
        if (!text.startsWith(word, at)) {
            throw unexpected();
        }
        at += word.length();
    }

    private void expect(char character) {
        if (peek() != character) {
            throw unexpected();
        }
        at++;
    }

    private char peek() {
        return at < text.length() ? text.charAt(at) : '\0';
    }

    private void space() {
        while (at < text.length()) {
            char character = text.charAt(at);
            if (character != ' ' && character != '\t' && character != '\n' && character != '\r') {
                return;
            }
            at++;
        }
    }

    private JsonParseException unexpected() {
        if (at >= text.length()) {
            return new JsonParseException("Unexpected end of JSON input");
        }
        return new JsonParseException("Unexpected token " + Json.quote(String.valueOf(text.charAt(at))) + " in JSON at position " + at);
    }
}
