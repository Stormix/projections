package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.Json;
import com.githubnext.projections.extractor.json.JsonValue;

/**
 * How the SDK names values in its messages, in JSON's terms, so every SDK says the same
 * (packages/schemas/fixtures/sdk/protocol.json), and how it fills the shared messages.
 */
final class Words {
    private Words() {}

    /**
     * A shared message with each {@code {placeholder}} filled, in one pass, as every SDK fills them: a value is never
     * read for placeholders of its own, and a placeholder with no value stays as written.
     *
     * @param template the message, from {@link Messages}
     * @param values each placeholder's name, then its value
     */
    static String say(String template, String... values) {
        StringBuilder said = new StringBuilder(template.length());
        int at = 0;
        while (at < template.length()) {
            int open = template.indexOf('{', at);
            int close = open < 0 ? -1 : template.indexOf('}', open + 1);
            if (close < 0) {
                break;
            }
            said.append(template, at, open);
            String name = template.substring(open + 1, close);
            String value = null;
            for (int index = 0; index + 1 < values.length; index += 2) {
                if (values[index].equals(name)) {
                    value = values[index + 1];
                    break;
                }
            }
            said.append(value == null ? template.substring(open, close + 1) : value);
            at = close + 1;
        }
        return said.append(template, at, template.length()).toString();
    }

    /** {@code value} as JSON, for messages; Java's null as JSON's. */
    static String quoted(JsonValue value) {
        return value == null ? "null" : Json.write(value);
    }

    /** {@code value} as a JSON string, for messages; Java's null as JSON's. */
    static String quoted(String value) {
        return value == null ? "null" : Json.quote(value);
    }

    /** {@code noun} with its indefinite article. */
    static String article(String noun) {
        boolean vowel = !noun.isEmpty() && "aeiouAEIOU".indexOf(noun.charAt(0)) >= 0;
        return (vowel ? "an " : "a ") + noun;
    }

    /** A number in a message, as JSON writes it. */
    static String number(long value) {
        return Long.toString(value);
    }
}
