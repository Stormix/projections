package com.githubnext.projections.extractors.jpa;

/** What kind of type a declaration declares. */
public enum TypeKind {
    /** A class. */
    CLASS,
    /** An interface. */
    INTERFACE,
    /** An enum, or a Kotlin {@code enum class}. */
    ENUM,
    /** A Java record. */
    RECORD,
    /** An annotation type: Java's {@code @interface}, Kotlin's {@code annotation class}. */
    ANNOTATION_TYPE,
    /** A Kotlin {@code object} or {@code companion object}. */
    OBJECT
}
