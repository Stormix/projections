package com.githubnext.projections.extractors.jpa;

import java.util.List;

/**
 * What a constant expression holds: Java and Kotlin literals, and {@code +} as the languages read it, concatenating
 * when
 * either side is a string and adding integers otherwise.
 */
sealed interface Constant {
    /** A string. */
    record StringValue(String value) implements Constant {}

    /** An integer and its type, whose width {@code +} wraps at as the languages do. */
    record IntegerValue(long value, Width width) implements Constant {}

    /** A boolean. */
    record BooleanValue(boolean value) implements Constant {}

    /**
     * An integer's type: Java's and Kotlin's {@code int} and {@code long}, and Kotlin's unsigned {@code UInt} and
     * {@code ULong}.
     */
    enum Width {
        INT,
        LONG,
        UINT,
        ULONG,
    }

    /** The bits of an {@code int}, read unsigned. */
    long UNSIGNED_INT = 0xffffffffL;

    /** The value as string concatenation writes it. */
    default String display() {
        if (this instanceof StringValue text) {
            return text.value();
        } else if (this instanceof IntegerValue integer) {
            return Long.toString(integer.value());
        } else {
            return Boolean.toString(((BooleanValue) this).value());
        }
    }

    /**
     * The value a field of the type named {@code type} holds when initialized to this: an integer widened to
     * {@code long} (or {@code ULong}) when the field is one, as assignment widens it; null for an integer a
     * floating-point or character field holds, which string concatenation writes differently. A type this reader
     * doesn't
     * know as an integer's, such as a Kotlin {@code typealias} (which it doesn't resolve), widens it too, so a sum
     * never
     * wraps at 32 bits when the field might be a {@code Long}.
     */
    default Constant declared(String type) {
        if (!(this instanceof IntegerValue integer)) {
            return this;
        }
        Width width = integer.width();
        if (type != null && List.of("float", "double", "Float", "Double", "char", "Char", "Character").contains(type)) {
            return null;
        } else if (type == null
                || List.of("int", "Integer", "Int", "short", "Short", "byte", "Byte", "UInt", "UShort", "UByte")
                        .contains(type)) {
            return integer;
        } else if (width == Width.INT) {
            return new IntegerValue(integer.value(), Width.LONG);
        } else if (width == Width.UINT) {
            return new IntegerValue(integer.value(), Width.ULONG);
        } else {
            return integer;
        }
    }

    /** {@code this + other}; null for a sum this reader doesn't evaluate. */
    default Constant plus(Constant other) {
        if (this instanceof IntegerValue left && other instanceof IntegerValue right) {
            return sum(left, right);
        } else if (this instanceof StringValue left) {
            return new StringValue(left.value() + other.display());
        } else if (other instanceof StringValue right) {
            return new StringValue(display() + right.value());
        } else {
            return null;
        }
    }

    /**
     * Two integers' sum in the wider of their types, wrapping at its width as Java and Kotlin do ({@code int} overflows
     * to negative). Null for a signed and an unsigned integer, which Kotlin doesn't add, or a {@code ULong} past
     * {@code long}.
     */
    private static Constant sum(IntegerValue left, IntegerValue right) {
        Width a = left.width();
        Width b = right.width();
        Width width;
        if (a == b) {
            width = a;
        } else if ((a == Width.INT && b == Width.LONG) || (a == Width.LONG && b == Width.INT)) {
            width = Width.LONG;
        } else if ((a == Width.UINT && b == Width.ULONG) || (a == Width.ULONG && b == Width.UINT)) {
            width = Width.ULONG;
        } else {
            return null;
        }
        long value;
        if (width == Width.INT) {
            value = (int) left.value() + (int) right.value();
        } else if (width == Width.LONG) {
            value = left.value() + right.value();
        } else if (width == Width.UINT) {
            value = ((left.value() & UNSIGNED_INT) + (right.value() & UNSIGNED_INT)) & UNSIGNED_INT;
        } else {
            long unsigned = left.value() + right.value();
            if (unsigned < 0) {
                return null;
            }
            value = unsigned;
        }
        return new IntegerValue(value, width);
    }
}
