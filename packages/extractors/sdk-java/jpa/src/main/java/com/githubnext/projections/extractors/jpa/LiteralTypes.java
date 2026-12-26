package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/** The types Kotlin infers for a property initialized to a literal, or a sum of literals. */
final class LiteralTypes {
    private LiteralTypes() {}
    /** The number types a sum of Kotlin literals may have, widest first. */
    private static final List<String> WIDEST_FIRST = List.of("String", "Double", "Float", "Long", "Int");

    /**
     * A number literal's type, {@code -} included: {@code 0L} is a {@code Long}, {@code 1.5f} a {@code Float}, and
     * {@code -0x1F} an {@code Int} (Kotlin has no hexadecimal floating-point literals).
     */
    static String numberType(String written) {
        String text = written.startsWith("-") ? written.substring(1) : written;
        boolean hex = text.startsWith("0x") || text.startsWith("0X");
        if (text.endsWith("L") || text.endsWith("l")) {
            return "Long";
        } else if (!hex && (text.endsWith("f") || text.endsWith("F"))) {
            return "Float";
        } else if (!hex && (text.contains(".") || text.contains("e") || text.contains("E"))) {
            return "Double";
        } else {
            return "Int";
        }
    }

    /**
     * The type Kotlin infers for a literal initializer: a sum is a {@code String} when a string takes part, and
     * otherwise the widest of its numbers.
     */
    static String literalType(Expr value) {
        if (value instanceof Expr.StringLiteral || value instanceof Expr.Template) {
            return "String";
        } else if (value instanceof Expr.BooleanLiteral) {
            return "Boolean";
        } else if (value instanceof Expr.NumberLiteral number) {
            return numberType(number.text());
        } else if (value instanceof Expr.Concatenation concatenation) {
            List<String> types = new ArrayList<>();
            for (Expr part : concatenation.parts()) {
                String type = literalType(part);
                if (type == null) {
                    return null;
                }
                types.add(type);
            }
            return WIDEST_FIRST.stream().filter(types::contains).findFirst().orElse(null);
        } else {
            return null;
        }
    }
}
