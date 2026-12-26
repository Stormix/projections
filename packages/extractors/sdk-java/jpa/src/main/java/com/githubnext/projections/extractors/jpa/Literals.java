package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * The lexer's state, and the literals it reads whole but quoted ones ({@link Strings}): comments and numbers.
 * {@link Lexer} reads the rest.
 */
abstract class Literals {
    private static final int BYTE_ORDER_MARK = 0xfeff;

    final int[] chars;

    int i;

    int line = 1;

    boolean newline = true;

    /** Whether a line break preceded the token being read. */
    boolean startsLine = true;

    final boolean kotlin;

    final String path;

    final List<Token> tokens = new ArrayList<>();

    Literals(String source, String path, boolean kotlin) {
        int start = 0;
        while (start < source.length() && source.codePointAt(start) == BYTE_ORDER_MARK) {
            start += Character.charCount(BYTE_ORDER_MARK);
        }
        this.chars = source.substring(start).codePoints().toArray();
        this.kotlin = kotlin;
        this.path = path;
    }

    static boolean identifierChar(int c) {
        return Text.alphanumeric(c) || c == '_' || c == '$';
    }

    /** The character {@code offset} after the current one, or -1 past the end. */
    int peek(int offset) {
        int at = i + offset;
        return at < chars.length ? chars[at] : -1;
    }

    String text(int start, int end) {
        return new String(chars, start, end - start);
    }

    void push(Token.Kind kind, String text, List<Token.Piece> pieces, int punct, int at) {
        tokens.add(new Token(kind, text, pieces, punct, at, startsLine));
        // Line breaks inside a literal don't separate it from the next token.
        newline = false;
    }

    void push(Token.Kind kind, String text, int at) {
        push(kind, text, List.of(), 0, at);
    }

    Unreadable error(int at, String message) {
        return new Unreadable("read", path, at, message);
    }

    /** Advances over {@code count} characters, counting the line breaks among them. */
    void advance(int count) {
        for (int n = 0; n < count; n++) {
            if (peek(0) == '\n') {
                line++;
                newline = true;
            }
            i++;
        }
    }

    void lineComment() {
        while (peek(0) >= 0 && peek(0) != '\n') {
            i++;
        }
    }

    /** {@code /* … *}{@code /}; Kotlin's nest. */
    void blockComment() throws Unreadable {
        int at = line;
        int depth = 0;
        while (true) {
            int first = peek(0);
            int second = peek(1);
            if (first == '/' && second == '*' && (depth == 0 || kotlin)) {
                depth++;
                i += 2;
            } else if (first == '*' && second == '/') {
                depth--;
                i += 2;
                if (depth == 0) {
                    return;
                }
            } else if (first >= 0) {
                advance(1);
            } else {
                throw error(at, "unclosed comment");
            }
        }
    }

    /**
     * A number: decimal, hexadecimal, octal or binary, with {@code _} separators, a fraction, an exponent and a suffix.
     */
    void number() {
        int start = i;
        boolean hex = peek(0) == '0' && (peek(1) == 'x' || peek(1) == 'X');
        while (peek(0) >= 0) {
            int c = peek(0);
            boolean exponent = hex ? (c == 'p' || c == 'P') : (c == 'e' || c == 'E');
            if (exponent && (peek(1) == '+' || peek(1) == '-')) {
                i += 2;
            } else if (identifierChar(c) || (c == '.' && Text.asciiDigit(peek(1)))) {
                i++;
            } else {
                break;
            }
        }
        push(Token.Kind.NUM, text(start, i), line);
    }
}
