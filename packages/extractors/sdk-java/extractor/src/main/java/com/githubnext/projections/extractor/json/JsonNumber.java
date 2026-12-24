package com.githubnext.projections.extractor.json;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.math.RoundingMode;

/**
 * A JSON number, kept as its JSON text, so a number read is written back exactly as it was and none loses precision:
 * read it as a {@code long}, a {@code double} or a {@link BigDecimal}. A number made from a {@code double} is written as
 * JavaScript writes it ({@code 1e+21}, {@code 0.000001}, {@code 1.5}).
 */
public final class JsonNumber implements JsonValue {
    /** The most significant digits a {@code double} needs to be read back exactly. */
    private static final int MAX_DOUBLE_DIGITS = 17;

    /** The largest decimal exponent JavaScript writes a number without an exponent at. */
    private static final int MAX_PLAIN_EXPONENT = 21;

    /** The smallest decimal exponent JavaScript writes a number without an exponent at. */
    private static final int MIN_PLAIN_EXPONENT = -6;

    private final String text;

    private JsonNumber(String text) {
        this.text = text;
    }

    /**
     * A JSON number.
     *
     * @param value the number
     * @return the JSON number
     */
    public static JsonNumber of(long value) {
        return new JsonNumber(Long.toString(value));
    }

    /**
     * A JSON number, written as JavaScript writes it: the shortest decimal that reads back as {@code value}.
     *
     * @param value the number, which must be finite
     * @return the JSON number
     * @throws IllegalArgumentException the number isn't finite, which JSON can't hold
     */
    public static JsonNumber of(double value) {
        if (!Double.isFinite(value)) {
            throw new IllegalArgumentException(JsonMessages.NUMBER_NOT_FINITE.replace("{value}", nonFinite(value)));
        }
        return new JsonNumber(javascript(value));
    }

    /**
     * A JSON number.
     *
     * @param value the number
     * @return the JSON number, written in plain notation unless its exponent is large
     */
    public static JsonNumber of(BigDecimal value) {
        return new JsonNumber(value.toString().replace("E", "e"));
    }

    /** A number {@link Json#parse(String)} read, its text checked by the parser. */
    static JsonNumber parsed(String text) {
        return new JsonNumber(text);
    }

    /**
     * The number as JSON text, as it was read or made.
     *
     * @return the text
     */
    public String text() {
        return text;
    }

    /**
     * The number exactly.
     *
     * @return the number
     */
    public BigDecimal bigDecimalValue() {
        return new BigDecimal(text);
    }

    /**
     * The number as a {@code double}, the nearest one to it.
     *
     * @return the number
     */
    public double doubleValue() {
        return Double.parseDouble(text);
    }

    /**
     * The number as a {@code long}, when it is a whole number a {@code long} holds ({@code 3}, {@code 3.0},
     * {@code 3e0}).
     *
     * @return the number
     * @throws ArithmeticException the number isn't a whole number, or is too large for a {@code long}
     */
    public long longValue() {
        return bigDecimalValue().longValueExact();
    }

    /**
     * Whether the number is a whole one a {@code long} holds.
     *
     * @return whether {@link #longValue()} reads it
     */
    public boolean isLong() {
        try {
            longValue();
            return true;
        } catch (ArithmeticException notWhole) {
            return false;
        }
    }

    /** Two numbers are equal when their values are, however they are written ({@code 1}, {@code 1.0}, {@code 1e0}). */
    @Override
    public boolean equals(Object other) {
        return other instanceof JsonNumber number && bigDecimalValue().compareTo(number.bigDecimalValue()) == 0;
    }

    @Override
    public int hashCode() {
        BigDecimal value = bigDecimalValue();
        return value.signum() == 0 ? 0 : value.stripTrailingZeros().hashCode();
    }

    @Override
    public String toString() {
        return text;
    }

    /** {@code NaN}, {@code Infinity} or {@code -Infinity}, as JavaScript names them. */
    private static String nonFinite(double value) {
        if (Double.isNaN(value)) {
            return "NaN";
        } else if (value > 0) {
            return "Infinity";
        } else {
            return "-Infinity";
        }
    }

    /**
     * A finite {@code double} as JavaScript's {@code Number.prototype.toString} writes it (ECMA-262 Number::toString):
     * the fewest significant digits that read back as it, the nearest such digits when several do, in plain notation
     * for exponents from -6 to 20 and in exponent notation otherwise.
     */
    static String javascript(double value) {
        if (value == 0) {
            return "0";
        }
        BigDecimal rounded = shortest(value);
        BigDecimal stripped = rounded.stripTrailingZeros();
        BigInteger unscaled = stripped.unscaledValue().abs();
        String digits = unscaled.toString();
        int k = digits.length();
        int n = k - stripped.scale();
        String sign = value < 0 ? "-" : "";
        return sign + notation(digits, k, n);
    }

    /**
     * The decimal with the fewest significant digits that reads back as {@code value}, the nearest to it when several
     * do (the even one on a tie), as ECMA-262 picks it. At each number of digits it tries the nearest such decimal and
     * its neighbors either side: where {@code value} is a power of two, the doubles below it are twice as close as
     * those above, so the nearest decimal can miss while its neighbor reads back.
     */
    private static BigDecimal shortest(double value) {
        BigDecimal exact = new BigDecimal(value);
        for (int precision = 1; precision < MAX_DOUBLE_DIGITS; precision++) {
            BigDecimal nearest = exact.round(new MathContext(precision, RoundingMode.HALF_EVEN));
            BigDecimal best = null;
            for (BigDecimal candidate : new BigDecimal[] {nearest, nearest.subtract(nearest.ulp()), nearest.add(nearest.ulp())}) {
                if (candidate.doubleValue() != value) {
                    continue;
                }
                int closer = best == null ? -1 : candidate.subtract(exact).abs().compareTo(best.subtract(exact).abs());
                boolean even = closer == 0 && !candidate.unscaledValue().testBit(0);
                if (closer < 0 || even) {
                    best = candidate;
                }
            }
            if (best != null) {
                return best;
            }
        }
        return exact.round(new MathContext(MAX_DOUBLE_DIGITS, RoundingMode.HALF_EVEN));
    }

    /** {@code digits} (there are {@code k}) times ten to the {@code n - k}, as ECMA-262 writes it. */
    private static String notation(String digits, int k, int n) {
        if (k <= n && n <= MAX_PLAIN_EXPONENT) {
            return digits + "0".repeat(n - k);
        } else if (0 < n && n <= MAX_PLAIN_EXPONENT) {
            return digits.substring(0, n) + "." + digits.substring(n);
        } else if (MIN_PLAIN_EXPONENT < n && n <= 0) {
            return "0." + "0".repeat(-n) + digits;
        } else {
            int exponent = n - 1;
            String written = (exponent < 0 ? "-" : "+") + Math.abs(exponent);
            String mantissa = k == 1 ? digits : digits.charAt(0) + "." + digits.substring(1);
            return mantissa + "e" + written;
        }
    }
}
