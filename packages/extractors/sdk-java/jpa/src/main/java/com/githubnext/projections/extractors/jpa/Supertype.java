package com.githubnext.projections.extractors.jpa;

import java.util.Objects;

/**
 * A type a declaration extends or implements.
 *
 * @param type the type as written
 * @param constructed whether it is a superclass: Java's {@code extends} of a class, or one Kotlin constructs
 *     ({@code Base()})
 */
public record Supertype(TypeRef type, boolean constructed) {
    /**
     * A supertype.
     *
     * @param type the type as written
     * @param constructed whether it is a superclass
     */
    public Supertype {
        Objects.requireNonNull(type, "type");
    }
}
