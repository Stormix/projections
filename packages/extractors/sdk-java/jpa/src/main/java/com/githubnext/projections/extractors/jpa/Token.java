package com.githubnext.projections.extractors.jpa;

import java.util.List;

/**
 * A token of Java or Kotlin source, with its line.
 *
 * @param kind what it is
 * @param text an identifier's name, a string's value or a number as written; {@code ""} otherwise
 * @param pieces a Kotlin string template's pieces; empty otherwise
 * @param punct a punctuation character's code point; 0 otherwise
 * @param line the line it starts on
 * @param newline whether a line break separates it from the previous token: Kotlin ends a statement there
 */
record Token(Token.Kind kind, String text, List<Piece> pieces, int punct, int line, boolean newline) {
    /** What a token is. */
    enum Kind {
        IDENT,
        STR,
        /** A Kotlin string with templates ({@code "${PREFIX}orders"}, {@code "$name"}), in pieces. */
        TEMPLATE,
        CHAR,
        NUM,
        PUNCT,
    }

    /**
     * A piece of a Kotlin string template: text, or the code of a {@code ${…}} or {@code $name} template.
     *
     * @param code whether it is code rather than text
     * @param text the text, or the code as written
     */
    record Piece(boolean code, String text) {}

    /** Whether it is the punctuation character {@code c}. */
    boolean is(int c) {
        return kind == Kind.PUNCT && punct == c;
    }
}
