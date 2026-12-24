package com.githubnext.projections.extractors.spring;

import java.util.Comparator;
import java.util.List;

/**
 * What the bean model's records share: the helper's defaults for what its JSON leaves out; and the order text is kept
 * in by name, by code point, as {@code spring-di} has always ordered properties and bean names.
 */
final class Models {
    /** Text in order of its code points: the order of its UTF-8 bytes, not of its UTF-16 code units. */
    static final Comparator<String> CODE_POINTS = Models::compareCodePoints;

    private Models() {}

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

    /** {@code found}, or no items when the JSON leaves the list out. */
    static <T> List<T> list(List<T> found) {
        return found == null ? List.of() : found;
    }

    /** {@code found}, or false when the JSON leaves the flag out. */
    static boolean flag(Boolean found) {
        return Boolean.TRUE.equals(found);
    }
}
