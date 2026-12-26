package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/** A whole Java or Kotlin source file: its package, imports and the declarations Java's or Kotlin's grammar reads. */
final class Declarations extends KotlinDeclarations {
    Declarations(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }

    Unit unit() throws Unreadable {
        // Kotlin's file annotations (`@file:JvmName("…")`) come before the package.
        while (kotlin && at('@') && "file".equals(identAt(1))) {
            annotations();
        }
        String packageName = "";
        if (atWord("package")) {
            bump();
            packageName = String.join(".", dotted());
            eat(';');
        }
        List<Import> imports = imports();
        if (kotlin) {
            Scope scope = kotlinTop();
            return new Unit(packageName, imports, scope.types(), scope.properties(), true);
        }
        return new Unit(packageName, imports, javaTop(), new ArrayList<>(), false);
    }
}
