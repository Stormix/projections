package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * Annotations and the arguments they hold: named or not, arrays of them, and nested annotations, written with {@code @}
 * or, in Kotlin, as a call. The constant expressions they hold are {@link Expressions}'.
 */
abstract class AnnotationArguments extends TypeArguments {
    AnnotationArguments(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }

    /** A constant expression: a primary, or primaries joined with {@code +}. */
    abstract Expr expr() throws Unreadable;


    /** The annotations at {@code @}: one, or Kotlin's {@code @field:[Id GeneratedValue]}. */
    final List<Annotation> annotations() throws Unreadable {
        int start = line();
        expect('@');
        String target = null;
        if (kotlin && ident() != null && atOffset(1, ':') && !atOffset(2, ':')) {
            target = ident();
            i += 2;
        }
        List<Annotation> list = new ArrayList<>();
        if (kotlin && eat('[')) {
            while (!eat(']')) {
                if (atEnd()) {
                    throw error("unclosed annotation list");
                }
                list.add(annotation(target, start));
            }
            return list;
        }
        list.add(annotation(target, start));
        return list;
    }

    /** Any annotations here, each kept. */
    final List<Annotation> annotationRun() throws Unreadable {
        List<Annotation> found = new ArrayList<>();
        while (at('@') && !"interface".equals(identAt(1))) {
            found.addAll(annotations());
        }
        return found;
    }

    Annotation annotation(String target, int start) throws Unreadable {
        String name = String.join(".", dotted());
        // Kotlin's arguments must start on the annotation's line; on the next, `(` begins something else.
        List<Arg> args = at('(') && !(kotlin && atNewline()) ? args() : new ArrayList<>();
        return new Annotation(name, target, args, start);
    }

    /** Arguments in parentheses: {@code (value)} or {@code (name = value, …)}. */
    final List<Arg> args() throws Unreadable {
        expect('(');
        List<Arg> args = new ArrayList<>();
        while (!eat(')')) {
            boolean named = ident() != null && atOffset(1, '=') && !atOffset(2, '=');
            String name = null;
            if (named) {
                name = ident();
                i += 2;
            }
            Expr value = argument();
            args.add(new Arg(name, value));
            if (!eat(',') && !at(')')) {
                throw error("expected `,` or `)`");
            }
        }
        return args;
    }

    final boolean atTerminator() {
        return at(',') || at(')') || at('}') || at(']');
    }

    /** One argument's value; one this parser doesn't read is skipped as {@link Expr.Other}. */
    final Expr argument() throws Unreadable {
        int start = i;
        try {
            Expr value = expr();
            if (atTerminator()) {
                return value;
            }
        } catch (Unreadable unread) {
            // Not a constant: skipped below.
        }
        i = start;
        while (!atTerminator()) {
            if (atEnd()) {
                throw error("unclosed arguments");
            }
            if (at('(') || at('[') || at('{')) {
                skipGroup();
            } else if (!skipTypeArguments()) {
                bump();
            }
        }
        return new Expr.Other();
    }


    /** Kotlin functions that build an array argument: {@code arrayOf("a", "b")}. */
    static boolean arrayBuilder(String name) {
        return name.equals("emptyArray") || name.endsWith("arrayOf") || name.endsWith("ArrayOf");
    }

    /** Elements up to {@code close}, separated by commas. */
    List<Expr> elements(int close) throws Unreadable {
        List<Expr> items = new ArrayList<>();
        while (!eat(close)) {
            items.add(argument());
            if (!eat(',') && !at(close)) {
                throw error("expected `,` or `" + Character.toString(close) + "`");
            }
        }
        return items;
    }

    /** A call after its name: a Kotlin array builder, or a nested annotation written without {@code @}. */
    Expr call(String name) throws Unreadable {
        if (arrayBuilder(name)) {
            bump();
            return new Expr.Array(elements(')'));
        }
        int start = line();
        List<Arg> args = args();
        return new Expr.NestedAnnotation(new Annotation(name, null, args, start));
    }
}
