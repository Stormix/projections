package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * One argument of an annotation: {@code name = "owners"}, or the single value of {@code @Table("owners")}.
 *
 * @param name the argument's name; null for the single {@code value}
 * @param value its value as written
 */
public record Arg(String name, Expr value) {
    /**
     * An argument.
     *
     * @param name the argument's name, or null
     * @param value its value as written
     */
    public Arg {
        Objects.requireNonNull(value, "value");
    }
}
