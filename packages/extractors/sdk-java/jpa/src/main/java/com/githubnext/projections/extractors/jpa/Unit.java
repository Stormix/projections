package com.githubnext.projections.extractors.jpa;

import java.util.List;
import java.util.Objects;

/**
 * A parsed source file. Its lists are its own, so a stage may add to them before the schema stage maps them.
 *
 * @param packageName its package: {@code com.example.clinic}, or {@code ""} for the default package
 * @param imports its imports, in order
 * @param types its top-level type declarations, in order
 * @param properties Kotlin's top-level properties, such as {@code const val} constants
 * @param kotlin whether it is Kotlin rather than Java
 */
public record Unit(
        String packageName, List<Import> imports, List<TypeDeclaration> types, List<Field> properties, boolean kotlin) {
    /**
     * A parsed source file.
     *
     * @param packageName its package, or {@code ""}
     * @param imports its imports, in order
     * @param types its top-level type declarations, in order
     * @param properties Kotlin's top-level properties
     * @param kotlin whether it is Kotlin
     */
    public Unit {
        Objects.requireNonNull(packageName, "packageName");
        Objects.requireNonNull(imports, "imports");
        Objects.requireNonNull(types, "types");
        Objects.requireNonNull(properties, "properties");
    }

    /** Its explicit (not wildcard) import that brings in the simple name {@code name}, or null. */
    Import explicitImport(String name) {
        for (Import imported : imports) {
            if (!imported.wildcard() && imported.simpleName().equals(name)) {
                return imported;
            }
        }
        return null;
    }
}
