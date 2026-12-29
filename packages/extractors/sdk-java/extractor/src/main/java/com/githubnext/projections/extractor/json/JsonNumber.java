package com.githubnext.projections.extractor.json;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.MathContext;
import java.math.RoundingMode;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * A JSON number, kept as its JSON text, so a number read is written back exactly as it was and none loses precision:
 * read it as a {@code long}, a {@code double} or a {@link BigDecimal}. A number made from a {@code double} is written as
 * JavaScript writes it ({@code 1e+21}, {@code 0.000001}, {@code 1.5}).
 *
 * <p>It also knows whether it is an integer or a double, as an extraction's exact numbers tell them apart ("Exact
 * numbers" in the extractions contract): one made from a {@code long} or a {@link BigInteger} is an integer, one made
 * from a {@code double} is a double, and one read from JSON text (or made from a {@link BigDecimal}) is an integer when
 * its text is digits alone and a double otherwise ({@code 1.0}, {@code 1e3}).
 */
public final class JsonNumber implements JsonValue {
    /** The largest integer JavaScript holds exactly, {@code Number.MAX_SAFE_INTEGER}, as the Engine checks numbers. */
    private static final BigInteger SAFE_INTEGER = BigInteger.TWO.pow(53).subtract(BigInteger.ONE);

    /** {@link #SAFE_INTEGER} as a {@code double}, which holds it exactly. */
    private static final double SAFE_DOUBLE = SAFE_INTEGER.doubleValue();

    /** JSON number text that is an integer's: digits alone, without a fraction or exponent. */
    private static final Pattern INTEGER_TEXT = Pattern.compile("-?[0-9]+");

    /** An integer's text as an exact number writes it. */
    private static final Pattern CANONICAL_INTEGER = Pattern.compile("-?(0|[1-9][0-9]*)");

    /** A double's text as an exact number writes it, as ECMAScript's {@code Number#toExponential()} does. */
    private static final Pattern CANONICAL_DOUBLE = Pattern.compile("-?[1-9](\\.[0-9]*[1-9])?e[+-](0|[1-9][0-9]*)");

    /** What a number is, as an exact number tells an integer from a double. */
    private enum Kind {
        /** Made from a {@code long} or a {@link BigInteger}: an integer, its text its digits. */
        INTEGER,
        /** Made from a {@code double}: a double, its text as JavaScript writes it. */
        DOUBLE,
        /** Read from JSON text, or made from a {@link BigDecimal}: an integer when its text is digits alone. */
        TEXT,
        /** An exact number's double text that no {@code double} writes ({@code 1e+400}): written as it was given. */
        HELD,
    }

    /** The most significant digits a {@code double} needs to be read back exactly. */
    private static final int MAX_DOUBLE_DIGITS = 17;

    /** The largest decimal exponent JavaScript writes a number without an exponent at. */
    private static final int MAX_PLAIN_EXPONENT = 21;

    /** The smallest decimal exponent JavaScript writes a number without an exponent at. */
    private static final int MIN_PLAIN_EXPONENT = -6;

    private final String text;

    private final Kind kind;

    private JsonNumber(String text, Kind kind) {
        this.text = text;
        this.kind = kind;
    }

    /**
     * A JSON number.
     *
     * @param value the number
     * @return the JSON number
     */
    public static JsonNumber of(long value) {
        return new JsonNumber(Long.toString(value), Kind.INTEGER);
    }

    /**
     * A JSON number, an integer of any size.
     *
     * @param value the number
     * @return the JSON number, written as its digits
     */
    public static JsonNumber of(BigInteger value) {
        return new JsonNumber(value.toString(), Kind.INTEGER);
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
        return new JsonNumber(javascript(value), Kind.DOUBLE);
    }

    /**
     * A JSON number.
     *
     * @param value the number
     * @return the JSON number, written in plain notation unless its exponent is large; an integer when that is digits
     *     alone, otherwise a double
     */
    public static JsonNumber of(BigDecimal value) {
        return new JsonNumber(value.toString().replace("E", "e"), Kind.TEXT);
    }

    /** A number {@link Json#parse(String)} read, its text checked by the parser. */
    static JsonNumber parsed(String text) {
        return new JsonNumber(text, Kind.TEXT);
    }

    /**
     * The number an exact number's canonical text stands for, as a reader reads {@code {"exactNumber": text}} back: an
     * integer's digits as that integer, and a double's exponent form as that double, or, when no {@code double} writes
     * the text ({@code 1e+400}, or more digits than a double has), a number that {@link #exactText()} gives back as it
     * was.
     *
     * @param text the exact number's text
     * @return the number; empty when the text isn't canonical ({@code "n/a"}, {@code "007"}, {@code "1E+20"}), so the
     *     object holds no exact number
     */
    public static Optional<JsonNumber> exact(String text) {
        if (CANONICAL_INTEGER.matcher(text).matches()) {
            return Optional.of(of(new BigInteger(text)));
        } else if (CANONICAL_DOUBLE.matcher(text).matches()) {
            double value = Double.parseDouble(text);
            boolean written = Double.isFinite(value) && exponential(value).equals(text);
            return Optional.of(written ? of(value) : new JsonNumber(text, Kind.HELD));
        } else {
            return Optional.empty();
        }
    }

    /**
     * The canonical text an extraction writes this number in as an exact number, {@code {"exactNumber": text}}, when it
     * is one the Engine can't hold: an integer outside ±(2^53 − 1) as its digits ({@code 9223372036854775807}), and an
     * integer-valued double of that magnitude in exponent form, as ECMAScript's {@code Number#toExponential()} writes it
     * ({@code 1e+308}, {@code 9.223372036854776e+18}), so an integer and a double never share a text. A double read from
     * JSON text is the double its text parses to, however it was spelled ({@code 1E+20} is {@code 1e+20}), or, past a
     * double's range, its own digits in exponent form ({@code 1E400} is {@code 1e+400}).
     *
     * @return the text; empty for a number within the safe range, or a fraction, which the Engine holds as it is
     */
    public Optional<String> exactText() {
        return switch (kind) {
            case HELD -> Optional.of(text);
            case INTEGER -> integerText(new BigInteger(text));
            case DOUBLE -> doubleText(Double.parseDouble(text));
            case TEXT -> INTEGER_TEXT.matcher(text).matches() ? integerText(new BigInteger(text)) : writtenDoubleText(text);
        };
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

    /** The canonical text of an integer past the safe range, or empty for one within it. */
    private static Optional<String> integerText(BigInteger value) {
        return value.abs().compareTo(SAFE_INTEGER) > 0 ? Optional.of(value.toString()) : Optional.empty();
    }

    /** The canonical text of an integer-valued double past the safe range, or empty for any other double. */
    private static Optional<String> doubleText(double value) {
        boolean whole = Double.isFinite(value) && Math.rint(value) == value;
        return whole && Math.abs(value) > SAFE_DOUBLE ? Optional.of(exponential(value)) : Optional.empty();
    }

    /**
     * The canonical text of a double's JSON text past the safe range: of the double it parses to, or, when it is past a
     * double's range, its own digits in exponent form.
     */
    private static Optional<String> writtenDoubleText(String text) {
        double value = Double.parseDouble(text);
        if (Double.isFinite(value)) {
            return doubleText(value);
        }
        BigDecimal number;
        try {
            number = new BigDecimal(text);
        } catch (NumberFormatException exponentTooLarge) {
            // An exponent no int holds: the Engine refuses the number, as it is.
            return Optional.empty();
        }
        // The digits' own trailing zeros are dropped as text: stripTrailingZeros would push the scale past an int's.
        String unscaled = number.unscaledValue().abs().toString();
        int end = unscaled.length();
        while (end > 1 && unscaled.charAt(end - 1) == '0') {
            end--;
        }
        String places = unscaled.substring(0, end);
        long power = (long) unscaled.length() - 1 - number.scale();
        return Optional.of(exponentForm(number.signum() < 0, places, power));
    }

    /** A finite, nonzero {@code double} as ECMAScript's {@code Number#toExponential()} writes it. */
    static String exponential(double value) {
        BigDecimal stripped = shortest(value).stripTrailingZeros();
        String digits = stripped.unscaledValue().abs().toString();
        return exponentForm(value < 0, digits, digits.length() - stripped.scale() - 1);
    }

    /** {@code digits}, with no trailing zero, times ten to the {@code power}, one digit before the point. */
    private static String exponentForm(boolean negative, String digits, long power) {
        String mantissa = digits.length() == 1 ? digits : digits.charAt(0) + "." + digits.substring(1);
        return (negative ? "-" : "") + mantissa + "e" + (power < 0 ? "-" : "+") + Math.abs(power);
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
