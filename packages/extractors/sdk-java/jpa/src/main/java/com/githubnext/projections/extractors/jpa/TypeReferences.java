package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * Type references: Java's {@code Map<String, List<Pet>>} and {@code byte[]}, Kotlin's {@code List<Pet>?} and function
 * types.
 */
abstract class TypeReferences extends Expressions {
    TypeReferences(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }


    /** A Java or Kotlin type at the current token. */
    final TypeRef typeRef() throws Unreadable {
        annotationRun();
        if (kotlin && atWord("suspend") && !atOffset(1, '.')) {
            bump();
        }
        if (kotlin && at('(')) {
            return functionType();
        }
        List<String> path = dotted();
        List<TypeRef> args = at('<') ? typeArgs() : new ArrayList<>();
        int array = 0;
        while (true) {
            // Java allows annotations on array dimensions (`String @NonNull []`); others after a type begin the next
            // declaration.
            int start = i;
            if (!kotlin) {
                annotationRun();
            }
            if (at('[') && atOffset(1, ']')) {
                i += 2;
            } else if (!kotlin && at('.') && atOffset(1, '.') && atOffset(2, '.')) {
                i += 3;
            } else {
                i = start;
                break;
            }
            array++;
        }
        boolean nullable = kotlin && eat('?');
        return new TypeRef(path, args, array, nullable);
    }

    /** A Kotlin function type, {@code (Int) -> Unit}, or a parenthesized type. */
    TypeRef functionType() throws Unreadable {
        skipGroup();
        List<String> path = new ArrayList<>();
        if (at('-') && atOffset(1, '>')) {
            i += 2;
            typeRef();
            path.add("Function");
        } else {
            path.add("Any");
        }
        boolean nullable = eat('?');
        return new TypeRef(path, new ArrayList<>(), 0, nullable);
    }

    /** Type arguments in {@code <…>}: types, wildcards and variance. */
    List<TypeRef> typeArgs() throws Unreadable {
        expect('<');
        List<TypeRef> args = new ArrayList<>();
        while (!eat('>')) {
            if (atEnd()) {
                throw error("unclosed type arguments");
            }
            if (eat('?') || eat('*')) {
                // A Java wildcard's bound is the argument it reads as; Kotlin's star is any.
                if (atWord("extends") || atWord("super")) {
                    bump();
                    args.add(typeRef());
                } else {
                    args.add(new TypeRef(new ArrayList<>(List.of("?")), new ArrayList<>(), 0, false));
                }
            } else {
                if (kotlin && (atWord("in") || atWord("out")) && identAt(1) != null) {
                    bump();
                }
                args.add(typeRef());
            }
            if (!eat(',') && !at('>')) {
                throw error("expected `,` or `>`");
            }
        }
        return args;
    }
}
