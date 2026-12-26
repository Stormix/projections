package com.githubnext.projections.extractors.jpa;

import java.util.List;

/**
 * Type arguments in expressions, such as Java's {@code Collections.<String, Long>emptyMap()} and Kotlin's
 * {@code mutableMapOf<String, Long>()}: skipped as one unit, so their commas don't end a field or a parameter, and told
 * apart from comparisons.
 */
abstract class TypeArguments extends Parser {
    TypeArguments(List<Token> tokens, String path, boolean kotlin) {
        super(tokens, path, kotlin);
    }


    /** Whether a token may appear inside type arguments. */
    static boolean inTypeArguments(Token token) {
        if (token.kind() == Token.Kind.IDENT) {
            return true;
        }
        return token.kind() == Token.Kind.PUNCT && ".,?*<>@()[]:-".indexOf(token.punct()) >= 0;
    }

    /**
     * The offset just past the {@code >} closing type arguments at the current {@code <}, if what follows reads as
     * them.
     */
    int typeArgumentsEnd() {
        long depth = 0;
        int offset = 0;
        while (true) {
            Token token = tokAt(offset);
            if (token == null || !inTypeArguments(token)) {
                return -1;
            }
            if (token.is('<')) {
                depth++;
            } else if (token.is('-') && atOffset(offset + 1, '>')) {
                offset++;
            } else if (token.is('>')) {
                depth--;
                if (depth == 0) {
                    return offset + 1;
                }
            }
            offset++;
        }
    }

    /**
     * Skips explicit type arguments of a call at {@code <}, and whether there were some: after {@code .} (Java's
     * {@code Collections.<K, V>emptyMap()}), or after a name and before a call, a lambda or {@code ::} (Kotlin's
     * {@code mutableMapOf<K, V>()}).
     */
    final boolean skipTypeArguments() throws Unreadable {
        if (!at('<') || i == 0) {
            return false;
        }
        boolean afterDot = t.get(i - 1).is('.');
        boolean afterName = t.get(i - 1).kind() == Token.Kind.IDENT;
        int end = typeArgumentsEnd();
        if (end < 0) {
            return false;
        }
        boolean call = atOffset(end, '(')
                || atOffset(end, '{')
                || atOffset(end, '.')
                || (atOffset(end, ':') && atOffset(end + 1, ':'));
        if (!(afterDot || (afterName && call))) {
            return false;
        }
        skipAngles();
        return true;
    }
}
