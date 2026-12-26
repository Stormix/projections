package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/** Kotlin properties, primary constructor parameters and the modifiers before them. */
abstract class KotlinMembers extends JavaDeclarations {
    private static final List<String> KOTLIN_MODIFIERS = List.of(
            "public", "protected", "private", "internal", "open", "final", "abstract", "sealed", "override", "lateinit",
            "const", "data", "enum", "annotation", "companion", "inner", "value", "inline", "external", "expect",
            "actual", "tailrec", "operator", "infix", "suspend", "vararg", "noinline", "crossinline", "fun");

    KotlinMembers(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }


    /** Whether the current word is a modifier: a soft keyword followed by another word or an annotation. */
    boolean kotlinModifier() {
        boolean nextWord = identAt(1) != null || atOffset(1, '@');
        return ident() != null && KOTLIN_MODIFIERS.contains(ident()) && nextWord && !t.get(i + 1).newline();
    }

    /** A property's initializer: its value when it is a constant expression ending the statement. */
    Expr kotlinValue() {
        int start = i;
        try {
            Expr value = expr();
            if (atEnd() || atNewline() || at(';') || at('}')) {
                return value;
            }
        } catch (Unreadable unread) {
            // Not a constant: read no value.
        }
        i = start;
        return null;
    }

    /**
     * A {@code val} or {@code var} at the current token, if it has a backing field: not an extension property, a
     * delegated one, or one with a getter and no initializer.
     */
    Field property(Prefix prefix) throws Unreadable {
        int start = line();
        bump();
        if (at('<')) {
            skipAngles();
        }
        if (at('(')) {
            // Destructuring declares local values, not properties.
            return null;
        }
        List<String> path = dotted();
        TypeRef type = eat(':') ? typeRef() : null;
        boolean initialized = eat('=');
        Expr value = initialized ? kotlinValue() : null;
        boolean computed = !initialized && (atWord("get") || prefix.modifiers().contains("abstract"));
        if (path.size() > 1 || atWord("by") || computed) {
            return null;
        }
        if (type == null && value != null) {
            String inferred = LiteralTypes.literalType(value);
            type = inferred == null
                    ? null
                    : new TypeRef(new ArrayList<>(List.of(inferred)), new ArrayList<>(), 0, false);
        }
        return new Field(path.get(0), type, prefix.annotations(), prefix.modifiers(), value, false, start);
    }

    /** The annotations and modifiers before a constructor parameter. */
    Prefix parameterPrefix() throws Unreadable {
        Prefix prefix = new Prefix();
        while (true) {
            if (at('@')) {
                prefix.annotations().addAll(annotations());
            } else if (kotlinModifier()) {
                prefix.modifiers().add(expectIdent());
            } else {
                return prefix;
            }
        }
    }

    /** A default value, up to the {@code ,} or {@code )} that ends it. */
    void skipDefault() throws Unreadable {
        while (!at(',') && !at(')')) {
            if (atEnd()) {
                throw error("unclosed constructor");
            }
            if (at('(') || at('[') || at('{')) {
                skipGroup();
            } else if (!skipTypeArguments()) {
                bump();
            }
        }
    }

    /** The primary constructor, if there is one: its {@code val} and {@code var} parameters are properties. */
    void primaryConstructor(TypeDeclaration declaration) throws Unreadable {
        int start = i;
        parameterPrefix();
        boolean constructor = atWord("constructor");
        if (constructor) {
            bump();
        }
        if (!constructor && !at('(')) {
            i = start;
            return;
        }
        if (!eat('(')) {
            throw error("expected the constructor's parameters");
        }
        while (!eat(')')) {
            int line = line();
            Prefix prefix = parameterPrefix();
            boolean property = atWord("val") || atWord("var");
            if (property) {
                bump();
            }
            String name = expectIdent();
            expect(':');
            TypeRef type = typeRef();
            if (eat('=')) {
                skipDefault();
            }
            if (property) {
                declaration.fields()
                        .add(new Field(name, type, prefix.annotations(), prefix.modifiers(), null, true, line));
            }
            if (!eat(',') && !at(')')) {
                throw error("expected `,` or `)`");
            }
        }
    }
}
