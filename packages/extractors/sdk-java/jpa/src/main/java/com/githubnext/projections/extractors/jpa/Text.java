package com.githubnext.projections.extractors.jpa;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

/**
 * Text as the Rust built-in reads and writes it: by code point (Rust's {@code char}), with Unicode's
 * {@code White_Space}, {@code Alphabetic} and {@code Numeric} as Rust's {@code char} predicates have them, lengths in
 * UTF-8 bytes where Rust measures a {@code str}, and strings ordered by code point, as Rust orders them.
 */
final class Text {
    /** Text in order of its code points: the order of its UTF-8 bytes, not of its UTF-16 code units. */
    static final Comparator<String> CODE_POINTS = Text::compareCodePoints;

    /** The bytes a percent-encoded part keeps as they are, besides ASCII letters and digits. */
    private static final String UNRESERVED = "-_.!~*'()";

    /** The first code point a JSON string writes as itself rather than as a {@code \\u} escape. */
    private static final int PRINTABLE = 0x20;

    /** The bits of a byte, read unsigned. */
    private static final int BYTE = 0xff;

    private Text() {}

    private static int compareCodePoints(String a, String b) {
        int at = 0;
        int bt = 0;
        while (at < a.length() && bt < b.length()) {
            int left = a.codePointAt(at);
            int right = b.codePointAt(bt);
            if (left != right) {
                return Integer.compare(left, right);
            }
            at += Character.charCount(left);
            bt += Character.charCount(right);
        }
        return Integer.compare(a.length() - at, b.length() - bt);
    }

    /** Whether {@code point} has Unicode's {@code White_Space} property, as Rust's {@code char::is_whitespace}. */
    static boolean whiteSpace(int point) {
        return (point >= '\t' && point <= '\r')
                || point == ' '
                || point == '\u0085'
                || point == '\u00a0'
                || point == '\u1680'
                || (point >= '\u2000' && point <= '\u200a')
                || point == '\u2028'
                || point == '\u2029'
                || point == '\u202f'
                || point == '\u205f'
                || point == '\u3000';
    }

    /** Rust's {@code char::is_alphabetic}: Unicode's {@code Alphabetic}. */
    static boolean alphabetic(int point) {
        return Character.isAlphabetic(point);
    }

    /** Rust's {@code char::is_alphanumeric}: {@code Alphabetic}, or {@code Numeric} (Nd, Nl and No). */
    static boolean alphanumeric(int point) {
        int type = Character.getType(point);
        return Character.isAlphabetic(point)
                || type == Character.DECIMAL_DIGIT_NUMBER
                || type == Character.LETTER_NUMBER
                || type == Character.OTHER_NUMBER;
    }

    /** Rust's {@code char::is_ascii_digit}. */
    static boolean asciiDigit(int point) {
        return point >= '0' && point <= '9';
    }

    /** Whether {@code text} is only white space, as Rust's {@code str::trim().is_empty()}. */
    static boolean blank(String text) {
        return text.codePoints().allMatch(Text::whiteSpace);
    }

    /** {@code text} without leading and trailing white space, as Rust's {@code str::trim}. */
    static String trim(String text) {
        return trimEnd(trimStart(text));
    }

    /** {@code text} without leading white space, as Rust's {@code str::trim_start}. */
    static String trimStart(String text) {
        int at = 0;
        while (at < text.length() && whiteSpace(text.codePointAt(at))) {
            at += Character.charCount(text.codePointAt(at));
        }
        return text.substring(at);
    }

    /** {@code text} without trailing white space, as Rust's {@code str::trim_end}. */
    static String trimEnd(String text) {
        int end = text.length();
        while (end > 0 && whiteSpace(text.codePointBefore(end))) {
            end -= Character.charCount(text.codePointBefore(end));
        }
        return text.substring(0, end);
    }

    /** {@code text}'s words, split at white space, as Rust's {@code str::split_whitespace}. */
    static List<String> words(String text) {
        List<String> words = new ArrayList<>();
        StringBuilder word = new StringBuilder();
        text.codePoints().forEach(point -> {
            if (!whiteSpace(point)) {
                word.appendCodePoint(point);
            } else if (word.length() > 0) {
                words.add(word.toString());
                word.setLength(0);
            }
        });
        if (word.length() > 0) {
            words.add(word.toString());
        }
        return words;
    }

    /** {@code text} in lowercase, as Rust's {@code str::to_lowercase}. */
    static String lowercase(String text) {
        return text.toLowerCase(Locale.ROOT);
    }

    /** {@code text}'s length in UTF-8 bytes, as Rust's {@code str::len}. */
    static int utf8Length(String text) {
        return text.getBytes(StandardCharsets.UTF_8).length;
    }

    /**
     * {@code text} from its UTF-8 byte {@code start} on, as Rust's {@code str::get(start..)}: empty when {@code start}
     * is
     * past its end or inside a character.
     */
    static String fromByte(String text, int start) {
        int bytes = 0;
        int at = 0;
        while (bytes < start && at < text.length()) {
            int point = text.codePointAt(at);
            bytes += utf8Length(new String(Character.toChars(point)));
            at += Character.charCount(point);
        }
        return bytes == start ? text.substring(at) : "";
    }

    /** {@code value}'s UTF-8 bytes, each but ASCII letters, digits and {@code -_.!~*'()} as {@code %XX}. */
    static String percent(String value) {
        StringBuilder result = new StringBuilder();
        for (byte b : value.getBytes(StandardCharsets.UTF_8)) {
            int unsigned = b & BYTE;
            boolean letter = (unsigned >= 'a' && unsigned <= 'z') || (unsigned >= 'A' && unsigned <= 'Z');
            if (letter || asciiDigit(unsigned) || UNRESERVED.indexOf(unsigned) >= 0) {
                result.append((char) unsigned);
            } else {
                result.append(String.format("%%%02X", unsigned));
            }
        }
        return result.toString();
    }

    /** {@code text} as a JSON string, escaped as serde_json writes one. */
    static String json(String text) {
        StringBuilder out = new StringBuilder("\"");
        text.codePoints().forEach(point -> {
            if (point == '"' || point == '\\') {
                out.append('\\').appendCodePoint(point);
            } else if (point == '\n') {
                out.append("\\n");
            } else if (point == '\r') {
                out.append("\\r");
            } else if (point == '\t') {
                out.append("\\t");
            } else if (point == '\b') {
                out.append("\\b");
            } else if (point == '\f') {
                out.append("\\f");
            } else if (point < PRINTABLE) {
                out.append(String.format("\\u%04x", point));
            } else {
                out.appendCodePoint(point);
            }
        });
        return out.append('"').toString();
    }

    /** {@code items} as a compact JSON array of strings, as the Rust SDK's {@code stable} writes one. */
    static String stable(List<String> items) {
        List<String> written = new ArrayList<>();
        for (String item : items) {
            written.add(json(item));
        }
        return "[" + String.join(",", written) + "]";
    }
}
