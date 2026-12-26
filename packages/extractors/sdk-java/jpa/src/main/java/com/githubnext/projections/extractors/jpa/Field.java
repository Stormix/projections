package com.githubnext.projections.extractors.jpa;

import java.util.List;
import java.util.Objects;

/**
 * A field: a Java field, or a Kotlin property with a backing field (one in the class body, or a {@code val} or
 * {@code var} constructor parameter).
 *
 * @param name the field's or property's name
 * @param type its type; null for a Kotlin property whose type is inferred from an initializer the parser couldn't read
 * @param annotations its annotations, in order
 * @param modifiers its modifiers as written: {@code static}, {@code final}, {@code transient}, {@code private},
 *     Kotlin's
 *     {@code const} or {@code lateinit}
 * @param value a constant's initializer, when it is a literal, a name or a concatenation of them; else null
 * @param parameter whether it is a record component or a Kotlin primary constructor's {@code val} or {@code var}
 *     parameter
 * @param line the line it is declared on
 */
public record Field(
        String name,
        TypeRef type,
        List<Annotation> annotations,
        List<String> modifiers,
        Expr value,
        boolean parameter,
        int line) {
    /**
     * A field.
     *
     * @param name the field's name
     * @param type its type, or null
     * @param annotations its annotations, in order
     * @param modifiers its modifiers as written
     * @param value a constant's initializer, or null
     * @param parameter whether it is a constructor parameter
     * @param line the line it is declared on
     */
    public Field {
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(annotations, "annotations");
        Objects.requireNonNull(modifiers, "modifiers");
    }

    /**
     * Whether it is declared with {@code modifier}.
     *
     * @param modifier the modifier
     * @return whether it is
     */
    public boolean hasModifier(String modifier) {
        return modifiers.contains(modifier);
    }
}
