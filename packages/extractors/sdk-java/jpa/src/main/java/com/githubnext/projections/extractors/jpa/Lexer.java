package com.githubnext.projections.extractors.jpa;

import java.util.List;

/**
 * Splits Java or Kotlin source into tokens with their lines. Comments are dropped; string, text block, raw string and
 * character literals are kept whole ({@link Literals}, {@link Strings}), so nothing inside them is read as code.
 */
final class Lexer extends Strings {
    private Lexer(String source, String path, boolean kotlin) {
        super(source, path, kotlin);
    }
    /** The tokens of a Java ({@code kotlin} false) or Kotlin source file. */
    static List<Token> lex(String source, String path, boolean kotlin) throws Unreadable {
        Lexer lexer = new Lexer(source, path, kotlin);
        while (lexer.peek(0) >= 0) {
            lexer.token(lexer.peek(0));
        }
        return lexer.tokens;
    }

    private static boolean identifierStart(int c) {
        return Text.alphabetic(c) || c == '_' || c == '$';
    }

    private void identifier() {
        int start = i;
        while (peek(0) >= 0 && identifierChar(peek(0))) {
            i++;
        }
        push(Token.Kind.IDENT, text(start, i), line);
    }

    /** A Kotlin identifier in backticks, such as {@code `when`}. */
    private void quotedIdentifier() throws Unreadable {
        int at = line;
        int start = i + 1;
        int end = start;
        while (end < chars.length && chars[end] != '`' && chars[end] != '\n') {
            end++;
        }
        if (end >= chars.length || chars[end] != '`') {
            throw error(at, "unclosed backtick identifier");
        }
        String name = text(start, end);
        i = end + 1;
        push(Token.Kind.IDENT, name, at);
    }

    /**
     * {@code @} right after an identifier is a Kotlin label ({@code this@Outer}, {@code return@forEach}), not an
     * annotation.
     */
    private void at() {
        boolean label = kotlin && i > 0 && identifierChar(chars[i - 1]);
        i++;
        if (label) {
            while (peek(0) >= 0 && identifierChar(peek(0))) {
                i++;
            }
        } else {
            push(Token.Kind.PUNCT, "", List.of(), '@', line);
        }
    }

    private void token(int c) throws Unreadable {
        boolean comment = c == '/' && (peek(1) == '/' || peek(1) == '*');
        if (!comment && !Text.whiteSpace(c)) {
            startsLine = newline;
            newline = false;
        }
        if (c == '/' && peek(1) == '/') {
            lineComment();
        } else if (c == '/' && peek(1) == '*') {
            blockComment();
        } else if (c == '"') {
            string();
        } else if (c == '\'') {
            character();
        } else if (c == '`' && kotlin) {
            quotedIdentifier();
        } else if (c == '@') {
            at();
        } else if (Text.asciiDigit(c) || (c == '.' && Text.asciiDigit(peek(1)))) {
            number();
        } else if (identifierStart(c)) {
            identifier();
        } else if (Text.whiteSpace(c)) {
            advance(1);
        } else {
            push(Token.Kind.PUNCT, "", List.of(), c, line);
            i++;
        }
    }
}
