package com.githubnext.projections.extractors.jpa;

/**
 * UTF-8 decoded as Rust's {@code String::from_utf8_lossy} decodes it, by the well-formed byte sequences of the Unicode
 * Standard's table 3-7: each maximal subpart of an ill-formed sequence becomes one U+FFFD.
 */
final class Utf8 {
    /** The highest byte that is a character on its own (ASCII). */
    private static final int ASCII_LAST = 0x7F;
    /** The lowest and highest continuation byte. */
    private static final int CONTINUATION_FIRST = 0x80;
    private static final int CONTINUATION_LAST = 0xBF;
    /** The lead bytes of two-byte sequences (C0 and C1 would only encode ASCII). */
    private static final int TWO_FIRST = 0xC2;
    private static final int TWO_LAST = 0xDF;
    /** The lead bytes of three-byte sequences, and those whose second byte is narrowed. */
    private static final int THREE_FIRST = 0xE0;
    private static final int THREE_LAST = 0xEF;
    private static final int THREE_OVERLONG = 0xE0;
    private static final int THREE_SURROGATES = 0xED;
    /** The lead bytes of four-byte sequences, and those whose second byte is narrowed. */
    private static final int FOUR_FIRST = 0xF0;
    private static final int FOUR_LAST = 0xF4;
    private static final int FOUR_OVERLONG = 0xF0;
    private static final int FOUR_BEYOND_UNICODE = 0xF4;
    /** The narrowed second bytes: above an overlong form, and below surrogates or code points beyond U+10FFFF. */
    private static final int AFTER_THREE_OVERLONG = 0xA0;
    private static final int BEFORE_SURROGATES = 0x9F;
    private static final int AFTER_FOUR_OVERLONG = 0x90;
    private static final int BEFORE_BEYOND_UNICODE = 0x8F;
    /** The bits a lead byte of each length, and a continuation byte, carry. */
    private static final int TWO_BITS = 0x1F;
    private static final int THREE_BITS = 0x0F;
    private static final int FOUR_BITS = 0x07;
    private static final int CONTINUATION_BITS = 0x3F;
    private static final int CONTINUATION_SHIFT = 6;
    /** A byte's unsigned value. */
    private static final int BYTE = 0xFF;
    /** What an ill-formed subpart becomes. */
    private static final char REPLACEMENT = '\uFFFD';

    private Utf8() {}

    /** {@code bytes} as UTF-8, each maximal subpart of an ill-formed sequence as U+FFFD. */
    static String lossy(byte[] bytes) {
        StringBuilder text = new StringBuilder(bytes.length);
        int at = 0;
        while (at < bytes.length) {
            int lead = bytes[at] & BYTE;
            int length = length(lead);
            if (lead <= ASCII_LAST) {
                text.append((char) lead);
                at++;
            } else if (length == 0) {
                text.append(REPLACEMENT);
                at++;
            } else {
                int point = lead & leadBits(length);
                int next = at + 1;
                boolean whole = true;
                for (int index = 1; index < length; index++, next++) {
                    int low = index == 1 ? secondFirst(lead) : CONTINUATION_FIRST;
                    int high = index == 1 ? secondLast(lead) : CONTINUATION_LAST;
                    if (next >= bytes.length || (bytes[next] & BYTE) < low || (bytes[next] & BYTE) > high) {
                        whole = false;
                        break;
                    }
                    point = (point << CONTINUATION_SHIFT) | (bytes[next] & CONTINUATION_BITS);
                }
                if (whole) {
                    text.appendCodePoint(point);
                } else {
                    text.append(REPLACEMENT);
                }
                at = next;
            }
        }
        return text.toString();
    }

    /** How many bytes a sequence with the lead byte {@code lead} (above ASCII) has, or 0 when it can't lead one. */
    private static int length(int lead) {
        if (lead >= TWO_FIRST && lead <= TWO_LAST) {
            return 2;
        } else if (lead >= THREE_FIRST && lead <= THREE_LAST) {
            return 3;
        } else if (lead >= FOUR_FIRST && lead <= FOUR_LAST) {
            return 4;
        } else {
            return 0;
        }
    }

    /** The bits a lead byte of a sequence of {@code length} bytes carries. */
    private static int leadBits(int length) {
        if (length == 2) {
            return TWO_BITS;
        } else if (length == 3) {
            return THREE_BITS;
        } else {
            return FOUR_BITS;
        }
    }

    /** The lowest second byte a sequence led by {@code lead} may have. */
    private static int secondFirst(int lead) {
        if (lead == THREE_OVERLONG) {
            return AFTER_THREE_OVERLONG;
        } else if (lead == FOUR_OVERLONG) {
            return AFTER_FOUR_OVERLONG;
        } else {
            return CONTINUATION_FIRST;
        }
    }

    /** The highest second byte a sequence led by {@code lead} may have. */
    private static int secondLast(int lead) {
        if (lead == THREE_SURROGATES) {
            return BEFORE_SURROGATES;
        } else if (lead == FOUR_BEYOND_UNICODE) {
            return BEFORE_BEYOND_UNICODE;
        } else {
            return CONTINUATION_LAST;
        }
    }
}
