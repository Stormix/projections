package com.githubnext.projections.extractors.jpa;

import java.util.List;

/** An annotation argument's value, or a constant's initializer, as written. */
public sealed interface Expr {
    /**
     * A string literal, unquoted and unescaped.
     *
     * @param value the string
     */
    record StringLiteral(String value) implements Expr {}

    /**
     * A number literal as written: {@code 255}, {@code 0x1F}, {@code 10L}, {@code -1}.
     *
     * @param text the literal
     */
    record NumberLiteral(String text) implements Expr {}

    /**
     * {@code true} or {@code false}.
     *
     * @param value the value
     */
    record BooleanLiteral(boolean value) implements Expr {}

    /**
     * A name, possibly qualified: an enum constant ({@code GenerationType.IDENTITY}) or a constant
     * ({@code Tables.OWNERS}).
     *
     * @param path the name, by segment
     */
    record Name(List<String> path) implements Expr {}

    /**
     * A class literal: {@code Owner.class} or {@code Owner::class}.
     *
     * @param path the class's name, by segment
     */
    record ClassLiteral(List<String> path) implements Expr {}

    /**
     * A nested annotation: {@code @JoinColumn(name = "owner_id")} in {@code joinColumns}.
     *
     * @param annotation the annotation
     */
    record NestedAnnotation(Annotation annotation) implements Expr {}

    /**
     * An array: Java's {@code {a, b}}, Kotlin's {@code [a, b]} or {@code arrayOf(a, b)}.
     *
     * @param items the items, in order
     */
    record Array(List<Expr> items) implements Expr {}

    /**
     * String concatenation, or a sum: {@code "owner" + "_id"}.
     *
     * @param parts the operands, in order
     */
    record Concatenation(List<Expr> parts) implements Expr {}

    /**
     * A Kotlin string template, {@code "${PREFIX}orders"}: text, and the names or other code it interpolates.
     *
     * @param parts the pieces, in order
     */
    record Template(List<Expr> parts) implements Expr {}

    /** Anything else, which no mapping reads. */
    record Other() implements Expr {}
}
