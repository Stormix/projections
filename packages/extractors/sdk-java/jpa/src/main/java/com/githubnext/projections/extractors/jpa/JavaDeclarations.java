package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * Java declarations: classes, interfaces, enums, records and annotation types, with their members
 * ({@link JavaMembers}).
 */
abstract class JavaDeclarations extends JavaMembers {
    JavaDeclarations(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }

    /** The kind of type declared here, if one is. */
    TypeKind javaKind() {
        String word = ident();
        if ("class".equals(word)) {
            return TypeKind.CLASS;
        } else if ("interface".equals(word)) {
            return TypeKind.INTERFACE;
        } else if ("enum".equals(word)) {
            return TypeKind.ENUM;
        } else if ("record".equals(word)) {
            // `record` is a name elsewhere; a record declaration names its components next.
            boolean declares = identAt(1) != null && (atOffset(2, '(') || atOffset(2, '<'));
            return declares ? TypeKind.RECORD : null;
        } else if (at('@') && "interface".equals(identAt(1))) {
            return TypeKind.ANNOTATION_TYPE;
        } else {
            return null;
        }
    }

    List<TypeDeclaration> javaTop() throws Unreadable {
        List<TypeDeclaration> types = new ArrayList<>();
        while (!atEnd()) {
            if (eat(';')) {
                continue;
            }
            Prefix prefix = javaPrefix();
            TypeKind kind = javaKind();
            if (kind != null) {
                types.add(javaType(kind, prefix));
            } else if (at('{')) {
                // A module declaration, or what this parser doesn't read.
                skipGroup();
            } else {
                bump();
            }
        }
        return types;
    }

    /** The types a header lists after {@code extends}, {@code implements} or {@code permits}. */
    void javaSupertypes(TypeDeclaration declaration) throws Unreadable {
        while (!at('{')) {
            String word = ident();
            if ("extends".equals(word)) {
                bump();
                boolean superclass = declaration.kind() == TypeKind.CLASS;
                do {
                    declaration.supertypes().add(new Supertype(typeRef(), superclass));
                } while (eat(','));
            } else if (word != null) {
                bump();
                typeRef();
                while (eat(',')) {
                    typeRef();
                }
            } else {
                throw error("expected `{` to open the declaration");
            }
        }
    }

    TypeDeclaration javaType(TypeKind kind, Prefix prefix) throws Unreadable {
        int start = line();
        i += kind == TypeKind.ANNOTATION_TYPE ? 2 : 1;
        TypeDeclaration declaration =
                TypeDeclaration.of(kind, expectIdent(), prefix.annotations(), prefix.modifiers(), start);
        if (at('<')) {
            skipAngles();
        }
        if (kind == TypeKind.RECORD) {
            components(declaration);
        }
        javaSupertypes(declaration);
        expect('{');
        if (kind == TypeKind.ENUM) {
            constants(declaration, "constant");
        }
        javaBody(declaration);
        return declaration;
    }

    /** A class body's members up to its closing <code>}</code>. */
    void javaBody(TypeDeclaration declaration) throws Unreadable {
        while (true) {
            if (eat('}')) {
                return;
            }
            if (atEnd()) {
                throw error("unclosed declaration of " + declaration.name());
            }
            if (eat(';')) {
                continue;
            }
            int start = line();
            Prefix prefix = javaPrefix();
            TypeKind kind = javaKind();
            if (kind != null) {
                declaration.nested().add(javaType(kind, prefix));
            } else if (at('{')) {
                skipGroup();
            } else if (compactConstructor(declaration)) {
                // A record's compact constructor: its name, then its body.
                bump();
                skipGroup();
            } else {
                javaMember(declaration, prefix, start);
            }
        }
    }

    /** Whether a record's compact constructor is here: its name, then its body. */
    boolean compactConstructor(TypeDeclaration declaration) {
        return declaration.kind() == TypeKind.RECORD && declaration.name().equals(ident()) && atOffset(1, '{');
    }
}
