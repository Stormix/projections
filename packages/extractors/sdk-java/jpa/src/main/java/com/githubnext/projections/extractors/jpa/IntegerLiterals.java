package com.githubnext.projections.extractors.jpa;

import java.math.BigInteger;

/**
 * Integer literals' values, as Java and Kotlin read them: decimal, hexadecimal, octal and binary, with their
 * separators, suffixes and ranges; and the character a {@code \\u} escape's digits name.
 */
final class IntegerLiterals {
    private IntegerLiterals() {}
    /** The largest code point. */
    private static final int MAX_CODE_POINT = 0x10ffff;

    private static final int HEX = 16;

    private static final int BINARY = 2;

    private static final int OCTAL = 8;

    private static final int DECIMAL = 10;

    /**
     * An integer literal's value and type, {@code -} included: decimal, hexadecimal ({@code 0x}), binary ({@code 0b})
     * or, in Java, octal (a leading {@code 0}), with {@code _} between digits and an {@code L} or {@code u} suffix.
     * Java
     * reads a hexadecimal, octal or binary literal as the bits of a 32-bit {@code int}, or with {@code L} a 64-bit
     * {@code long}, so {@code 0xFFFFFFFF} is -1; Kotlin reads one as its digits' value, an {@code Int} when it fits and
     * a {@code Long} otherwise, so there it is 4294967295. Null for a floating-point literal, a misplaced {@code _} or
     * one out of its type's range.
     */
    static Constant integer(String written, boolean kotlin) {
        boolean negative = written.startsWith("-");
        String literal = negative ? written.substring(1) : written;
        int end = literal.length();
        while (end > 0 && "LluU".indexOf(literal.charAt(end - 1)) >= 0) {
            end--;
        }
        String body = literal.substring(0, end);
        String suffix = literal.substring(end);
        boolean isLong = suffix.contains("L") || suffix.contains("l");
        int radix;
        String digits;
        if (body.startsWith("0x") || body.startsWith("0X")) {
            radix = HEX;
            digits = body.substring(2);
        } else if (body.startsWith("0b") || body.startsWith("0B")) {
            radix = BINARY;
            digits = body.substring(2);
        } else if (!kotlin && body.length() > 1 && body.startsWith("0")) {
            radix = OCTAL;
            digits = body;
        } else {
            radix = DECIMAL;
            digits = body;
        }
        // Kotlin has no octal literals, and rejects a decimal one with a leading zero.
        boolean leadingZero = kotlin && radix == DECIMAL && digits.length() > 1 && digits.startsWith("0");
        boolean misplaced = digits.startsWith("_") || digits.startsWith("+") || digits.endsWith("_");
        if (leadingZero || digits.isEmpty() || misplaced) {
            return null;
        }
        BigInteger magnitude = unsigned(digits.replace("_", ""), radix);
        if (magnitude == null || magnitude.bitLength() > Long.SIZE) {
            return null;
        }
        if (kotlin) {
            return kotlinInteger(magnitude, negative, isLong, suffix.contains("u") || suffix.contains("U"));
        }
        Constant.Width width = isLong ? Constant.Width.LONG : Constant.Width.INT;
        if (radix == DECIMAL) {
            // Java's largest literal, 2147483648 (or 9223372036854775808L), may only follow a `-`.
            BigInteger max = BigInteger.valueOf(isLong ? Long.MAX_VALUE : Integer.MAX_VALUE)
                    .add(BigInteger.valueOf(negative ? 1 : 0));
            if (magnitude.compareTo(max) > 0) {
                return null;
            }
            BigInteger value = negative ? magnitude.negate() : magnitude;
            return value.bitLength() < Long.SIZE ? new Constant.IntegerValue(value.longValue(), width) : null;
        }
        if (isLong) {
            long value = magnitude.longValue();
            return new Constant.IntegerValue(negative ? -value : value, width);
        }
        if (magnitude.bitLength() > Integer.SIZE) {
            return null;
        }
        int value = magnitude.intValue();
        return new Constant.IntegerValue(negative ? -value : value, width);
    }

    private static Constant kotlinInteger(BigInteger magnitude, boolean negative, boolean isLong, boolean unsigned) {
        if (unsigned) {
            boolean small = !isLong && magnitude.bitLength() <= Integer.SIZE;
            Constant.Width width = small ? Constant.Width.UINT : Constant.Width.ULONG;
            if (magnitude.bitLength() >= Long.SIZE || negative) {
                return null;
            }
            return new Constant.IntegerValue(magnitude.longValue(), width);
        }
        if (magnitude.bitLength() >= Long.SIZE) {
            return null;
        }
        long value = negative ? -magnitude.longValue() : magnitude.longValue();
        boolean small = !isLong && value >= Integer.MIN_VALUE && value <= Integer.MAX_VALUE;
        return new Constant.IntegerValue(value, small ? Constant.Width.INT : Constant.Width.LONG);
    }

    /**
     * {@code digits} in {@code radix}, as Rust's {@code u64::from_str_radix} reads them before its range check: an
     * optional {@code +}, then ASCII digits of the radix; null when they aren't.
     */
    private static BigInteger unsigned(String digits, int radix) {
        String rest = digits.startsWith("+") ? digits.substring(1) : digits;
        if (rest.isEmpty()) {
            return null;
        }
        BigInteger value = BigInteger.ZERO;
        BigInteger base = BigInteger.valueOf(radix);
        for (int at = 0; at < rest.length(); at++) {
            int digit = asciiDigit(rest.charAt(at), radix);
            if (digit < 0) {
                return null;
            }
            // Past 64 bits it's too large for either caller, which rejects it: only the digits are still checked.
            if (value.bitLength() <= Long.SIZE) {
                value = value.multiply(base).add(BigInteger.valueOf(digit));
            }
        }
        return value;
    }

    /** The value of the ASCII digit {@code c} in {@code radix}, or -1. */
    private static int asciiDigit(char c, int radix) {
        int digit;
        if (c >= '0' && c <= '9') {
            digit = c - '0';
        } else if (c >= 'a' && c <= 'z') {
            digit = c - 'a' + DECIMAL;
        } else if (c >= 'A' && c <= 'Z') {
            digit = c - 'A' + DECIMAL;
        } else {
            return -1;
        }
        return digit < radix ? digit : -1;
    }

    /**
     * The character a {@code \\u} escape's {@code digits} name, as Rust's {@code u32::from_str_radix(digits, 16)} and
     * {@code char::from_u32} read them; {@code fallback} when they name none.
     */
    static int hexScalar(String digits, int fallback) {
        BigInteger value = unsigned(digits, HEX);
        if (value == null || value.compareTo(BigInteger.valueOf(MAX_CODE_POINT)) > 0) {
            return fallback;
        }
        int point = value.intValue();
        return point >= Character.MIN_SURROGATE && point <= Character.MAX_SURROGATE ? fallback : point;
    }
}
