package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * A class, interface, enum, record or Kotlin object, and the types nested in it. Its lists are its own, so a stage may
 * add to them before the schema stage maps them.
 *
 * @param kind what kind of type it is
 * @param name its simple name
 * @param annotations its annotations, in order
 * @param modifiers its modifiers as written: {@code abstract}, {@code public}, Kotlin's {@code data} or {@code open}
 * @param supertypes Java's {@code extends} and Kotlin's supertypes, in order
 * @param fields its fields, and a Kotlin class's properties, in order
 * @param constants an enum's constants, in order
 * @param nested the types declared inside it
 * @param line the line it is declared on
 */
public record TypeDeclaration(
        TypeKind kind,
        String name,
        List<Annotation> annotations,
        List<String> modifiers,
        List<Supertype> supertypes,
        List<Field> fields,
        List<String> constants,
        List<TypeDeclaration> nested,
        int line) {
    /**
     * A declaration.
     *
     * @param kind what kind of type it is
     * @param name its simple name
     * @param annotations its annotations, in order
     * @param modifiers its modifiers as written
     * @param supertypes its supertypes, in order
     * @param fields its fields, in order
     * @param constants an enum's constants, in order
     * @param nested the types declared inside it
     * @param line the line it is declared on
     */
    public TypeDeclaration {
        Objects.requireNonNull(kind, "kind");
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(annotations, "annotations");
        Objects.requireNonNull(modifiers, "modifiers");
        Objects.requireNonNull(supertypes, "supertypes");
        Objects.requireNonNull(fields, "fields");
        Objects.requireNonNull(constants, "constants");
        Objects.requireNonNull(nested, "nested");
    }

    /**
     * A declaration of {@code kind} named {@code name} at {@code line}, with {@code annotations} and {@code modifiers}
     * and nothing in it yet.
     *
     * @param kind what kind of type it is
     * @param name its simple name
     * @param annotations its annotations
     * @param modifiers its modifiers
     * @param line the line it is declared on
     * @return the declaration, its lists its own
     */
    public static TypeDeclaration of(
            TypeKind kind, String name, List<Annotation> annotations, List<String> modifiers, int line) {
        return new TypeDeclaration(
                kind,
                name,
                new ArrayList<>(annotations),
                new ArrayList<>(modifiers),
                new ArrayList<>(),
                new ArrayList<>(),
                new ArrayList<>(),
                new ArrayList<>(),
                line);
    }
}
