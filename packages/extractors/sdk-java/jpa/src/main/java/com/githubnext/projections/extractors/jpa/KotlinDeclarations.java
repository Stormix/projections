package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * Kotlin declarations: classes, interfaces, objects and enum classes, with their properties and primary constructors
 * ({@link KotlinMembers}). Functions, initializers and other statements are skipped.
 */
abstract class KotlinDeclarations extends KotlinMembers {
    /** What a Kotlin scope (a file or a class body) declares. */
    record Scope(List<TypeDeclaration> types, List<Field> properties) {
        Scope() {
            this(new ArrayList<>(), new ArrayList<>());
        }
    }

    KotlinDeclarations(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }

    TypeKind kotlinKind(List<String> modifiers) {
        String word = ident();
        if ("class".equals(word) && modifiers.contains("enum")) {
            return TypeKind.ENUM;
        } else if ("class".equals(word) && modifiers.contains("annotation")) {
            return TypeKind.ANNOTATION_TYPE;
        } else if ("class".equals(word)) {
            return TypeKind.CLASS;
        } else if ("interface".equals(word)) {
            return TypeKind.INTERFACE;
        } else if ("object".equals(word)) {
            return TypeKind.OBJECT;
        } else {
            return null;
        }
    }

    /** Whether a type keyword declares a type: an {@code object} without a name is an expression unless a companion. */
    boolean declares(TypeKind kind, List<String> modifiers) {
        String next = identAt(1);
        boolean named = next != null && !next.equals("constructor");
        return kind != TypeKind.OBJECT || named || modifiers.contains("companion");
    }

    /** One step of a scope: a declaration, or a token skipped. */
    void kotlinStep(Scope scope, Prefix pending) throws Unreadable {
        TypeKind kind;
        if (at('@')) {
            pending.annotations().addAll(annotations());
        } else if (kotlinModifier()) {
            pending.modifiers().add(expectIdent());
        } else if (atWord("val") || atWord("var")) {
            Field property = property(pending.take());
            if (property != null) {
                scope.properties().add(property);
            }
        } else if ((kind = kotlinKind(pending.modifiers())) != null && declares(kind, pending.modifiers())) {
            scope.types().add(kotlinType(kind, pending.take()));
        } else if (at('(') || at('[') || at('{')) {
            pending.clear();
            skipGroup();
        } else {
            pending.clear();
            bump();
        }
    }

    Scope kotlinTop() throws Unreadable {
        Scope scope = new Scope();
        Prefix pending = new Prefix();
        while (!atEnd()) {
            kotlinStep(scope, pending);
        }
        return scope;
    }

    /** A class body's members up to its closing <code>}</code>. */
    void kotlinBody(TypeDeclaration declaration) throws Unreadable {
        if (declaration.kind() == TypeKind.ENUM) {
            constants(declaration, "entry");
        }
        Scope scope = new Scope();
        Prefix pending = new Prefix();
        while (!eat('}')) {
            if (atEnd()) {
                throw error("unclosed declaration of " + declaration.name());
            }
            kotlinStep(scope, pending);
        }
        declaration.fields().addAll(scope.properties());
        declaration.nested().addAll(scope.types());
    }

    /** The supertypes after {@code :}, marking those the class constructs ({@code Base()}). */
    void kotlinSupertypes(TypeDeclaration declaration) throws Unreadable {
        while (true) {
            TypeRef type = typeRef();
            boolean constructed = at('(') && !atNewline();
            if (constructed) {
                skipGroup();
            }
            if (atWord("by")) {
                // Delegation to an object or a constructed one.
                bump();
                dotted();
                if (at('(')) {
                    skipGroup();
                }
            }
            declaration.supertypes().add(new Supertype(type, constructed));
            if (!eat(',')) {
                return;
            }
        }
    }

    TypeDeclaration kotlinType(TypeKind kind, Prefix prefix) throws Unreadable {
        int start = line();
        bump();
        boolean anonymous = kind == TypeKind.OBJECT && (ident() == null || atWord("constructor"));
        String name = anonymous ? "Companion" : expectIdent();
        TypeDeclaration declaration = TypeDeclaration.of(kind, name, prefix.annotations(), prefix.modifiers(), start);
        if (at('<')) {
            skipAngles();
        }
        primaryConstructor(declaration);
        if (eat(':')) {
            kotlinSupertypes(declaration);
        }
        if (atWord("where")) {
            bump();
            while (!at('{') && !atEnd() && !atNewline()) {
                bump();
            }
        }
        if (eat('{')) {
            kotlinBody(declaration);
        }
        return declaration;
    }
}
