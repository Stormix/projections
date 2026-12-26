package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/** The pieces of a Kotlin string template, as the constant expressions they are. */
final class Templates {
    private Templates() {}
    /**
     * A template piece: its text, a character literal (<code>${'$'}</code>), a name ({@code $PREFIX},
     * <code>${Names.TABLE}</code>), or other code, which no mapping reads.
     */
    static Expr interpolated(Token.Piece piece) {
        if (!piece.code()) {
            return new Expr.StringLiteral(piece.text());
        }
        String code = Text.trim(piece.text());
        int[] points = code.codePoints().toArray();
        if (points.length == 3 && points[0] == '\'' && points[2] == '\'') {
            return new Expr.StringLiteral(Character.toString(points[1]));
        }
        List<String> path = new ArrayList<>();
        boolean names = true;
        for (String part : code.split("\\.", -1)) {
            String trimmed = Text.trim(part);
            path.add(trimmed);
            names &= name(trimmed);
        }
        return names ? new Expr.Name(path) : new Expr.Other();
    }

    /** Whether {@code part} is a name: a letter or {@code _}, then letters, digits and {@code _}. */
    static boolean name(String part) {
        if (part.isEmpty()) {
            return false;
        }
        int first = part.codePointAt(0);
        return (Text.alphabetic(first) || first == '_')
                && part.codePoints().allMatch(c -> Text.alphanumeric(c) || c == '_');
    }
}
