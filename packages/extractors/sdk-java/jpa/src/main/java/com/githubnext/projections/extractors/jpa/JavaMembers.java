package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * A Java class body's members: fields (with their constant initializers), methods and constructors, which are skipped,
 * a record's components and an enum's constants (and Kotlin's entries).
 */
abstract class JavaMembers extends TypeReferences {
    private static final List<String> JAVA_MODIFIERS = List.of(
            "public", "protected", "private", "static", "final", "transient", "volatile", "abstract", "native",
            "synchronized", "strictfp", "default", "sealed");

    JavaMembers(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }


    /** The annotations and modifiers before a declaration, in any order. */
    Prefix javaPrefix() throws Unreadable {
        Prefix prefix = new Prefix();
        while (true) {
            if (at('@') && !"interface".equals(identAt(1))) {
                prefix.annotations().addAll(annotations());
            } else if (ident() != null && JAVA_MODIFIERS.contains(ident())) {
                prefix.modifiers().add(ident());
                bump();
            } else if (atWord("non") && atOffset(1, '-') && "sealed".equals(identAt(2))) {
                i += 3;
            } else {
                return prefix;
            }
        }
    }

    /** A record's components, which are its fields. */
    void components(TypeDeclaration declaration) throws Unreadable {
        expect('(');
        while (!eat(')')) {
            int start = line();
            Prefix prefix = javaPrefix();
            TypeRef type = typeRef();
            String name = expectIdent();
            declaration.fields()
                    .add(new Field(name, type, prefix.annotations(), prefix.modifiers(), null, true, start));
            if (!eat(',') && !at(')')) {
                throw error("expected `,` or `)`");
            }
        }
    }

    /** An enum's constants (Kotlin's entries), up to the {@code ;} that ends them or the body's <code>}</code>. */
    void constants(TypeDeclaration declaration, String called) throws Unreadable {
        while (true) {
            annotationRun();
            if (eat(';') || at('}')) {
                return;
            }
            declaration.constants().add(expectIdent());
            if (at('(')) {
                skipGroup();
            }
            if (at('{')) {
                skipGroup();
            }
            if (!eat(',') && !at(';') && !at('}')) {
                throw error("expected `,`, `;` or `}` after an enum " + called);
            }
        }
    }

    /** A field declaration, or a method or constructor, which is skipped. */
    void javaMember(TypeDeclaration declaration, Prefix prefix, int start) throws Unreadable {
        if (at('<')) {
            skipAngles();
        }
        TypeRef type = typeRef();
        // A constructor's name is its type; a method's follows its return type.
        if (at('(') || (ident() != null && atOffset(1, '('))) {
            if (!at('(')) {
                bump();
            }
            skipMethod();
            return;
        }
        while (true) {
            String name = expectIdent();
            int array = type.array();
            while (at('[') && atOffset(1, ']')) {
                i += 2;
                array++;
            }
            TypeRef declared = new TypeRef(type.path(), type.args(), array, type.nullable());
            Expr value = eat('=') ? initializer() : null;
            List<Annotation> annotations = new ArrayList<>(prefix.annotations());
            List<String> modifiers = new ArrayList<>(prefix.modifiers());
            declaration.fields().add(new Field(name, declared, annotations, modifiers, value, false, start));
            if (eat(';')) {
                return;
            }
            if (!eat(',')) {
                throw error("expected `,` or `;` after a field");
            }
        }
    }

    /** A method's parameters, {@code throws} clause, default value and body. */
    void skipMethod() throws Unreadable {
        skipGroup();
        while (true) {
            if (atEnd()) {
                throw error("unclosed method");
            }
            if (eat(';')) {
                return;
            }
            if (at('{')) {
                skipGroup();
                return;
            }
            if (at('(') || at('[')) {
                skipGroup();
            } else {
                bump();
            }
        }
    }

    /**
     * A field's initializer up to the {@code ,} or {@code ;} that ends it: its value when it is a constant expression,
     * and otherwise none.
     */
    Expr initializer() throws Unreadable {
        int start = i;
        try {
            Expr value = expr();
            if (at(',') || at(';')) {
                return value;
            }
        } catch (Unreadable unread) {
            // Not a constant: skipped below.
        }
        i = start;
        while (!(at(',') || at(';'))) {
            if (atEnd()) {
                throw error("unclosed field initializer");
            }
            if (atWord("new")) {
                // `new HashMap<String, Long>()`: the type's commas don't end the field.
                bump();
                typeRef();
            } else if (at('(') || at('[') || at('{')) {
                skipGroup();
            } else if (!skipTypeArguments()) {
                bump();
            }
        }
        return null;
    }
}
