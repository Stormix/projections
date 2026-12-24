package com.githubnext.projections.extractor;

import java.util.Comparator;

/**
 * Strings in UTF-8 byte order, as the Rust SDK and Python sort paths: code point order, which differs from Java's
 * {@link String#compareTo} (UTF-16 code unit order) only past the surrogates.
 */
final class ByteOrder {
    /** The order. */
    static final Comparator<String> COMPARATOR = ByteOrder::compare;

    private ByteOrder() {}

    private static int compare(String left, String right) {
        int at = 0;
        while (at < left.length() && at < right.length()) {
            int a = left.codePointAt(at);
            int b = right.codePointAt(at);
            if (a != b) {
                return Integer.compare(a, b);
            }
            at += Character.charCount(a);
        }
        return Integer.compare(left.length() - at, right.length() - at);
    }
}
