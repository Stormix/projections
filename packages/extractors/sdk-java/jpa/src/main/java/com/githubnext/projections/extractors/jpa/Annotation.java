package com.githubnext.projections.extractors.jpa;

import java.util.List;
import java.util.Objects;

/**
 * An annotation, such as {@code @Table(name = "owners")}, with its arguments.
 *
 * @param name the name as written: {@code Entity}, {@code jakarta.persistence.Entity} or an import alias
 * @param target a Kotlin use-site target, such as {@code field} in {@code @field:Column}; null for none
 * @param args its arguments, in order
 * @param line the line it is on
 */
public record Annotation(String name, String target, List<Arg> args, int line) {
    /**
     * An annotation.
     *
     * @param name the name as written
     * @param target a Kotlin use-site target, or null
     * @param args its arguments, in order
     * @param line the line it is on
     */
    public Annotation {
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(args, "args");
    }

    /** Its argument {@code name}'s value, or null: {@code value} is also the single unnamed one. */
    Expr arg(String name) {
        for (Arg arg : args) {
            if (name.equals(arg.name()) || ("value".equals(name) && arg.name() == null)) {
                return arg.value();
            }
        }
        return null;
    }
}
