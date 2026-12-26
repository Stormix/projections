package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * Quoted literals: strings ({@code "…"}, Java's text blocks and Kotlin's raw strings between {@code """}, with Kotlin's
 * templates), character literals, and the escapes they share.
 */
abstract class Strings extends Literals {
    private static final int REPLACEMENT = 0xfffd;

    /** An octal escape stops before its value would pass a byte: Java's {@code \377} is the largest. */
    private static final int OCTAL_STOP = 32;

    private static final int OCTAL = 8;

    /** The digits of a {@code \\uXXXX} escape. */
    private static final int UNICODE_DIGITS = 4;

    private static final int BACKSPACE = 8;

    private static final int FORM_FEED = 12;

    Strings(String source, String path, boolean kotlin) {
        super(source, path, kotlin);
    }

    /** A character literal inside a template's code, kept as written: its quote or brace is no delimiter. */
    void templateCharacter(StringBuilder code) throws Unreadable {
        int start = i;
        character();
        tokens.remove(tokens.size() - 1);
        code.append(text(start, i));
    }

    /**
     * The code of a Kotlin template expression after {@code ${}, as written up to its closing {@code }}: it may hold
     * strings, characters and braces of its own.
     */
    String template(int at) throws Unreadable {
        int depth = 1;
        StringBuilder code = new StringBuilder();
        i += 2;
        while (true) {
            int c = peek(0);
            if (c == '{') {
                depth++;
            } else if (c == '}' && depth == 1) {
                i++;
                return code.toString();
            } else if (c == '}') {
                depth--;
            } else if (c == '"') {
                string();
                Token inner = tokens.remove(tokens.size() - 1);
                // The string as Rust's Debug writes it: it is code, never a name the mapping reads.
                code.append(inner.kind() == Token.Kind.STR ? Text.json(inner.text()) : "\"\u2026\"");
                continue;
            } else if (c == '\'') {
                templateCharacter(code);
                continue;
            } else if (c < 0) {
                throw error(at, "unclosed string template");
            }
            code.appendCodePoint(chars[i]);
            advance(1);
        }
    }

    /** A Kotlin {@code $name} template's name. */
    String templateName() {
        int start = i + 1;
        i = start;
        while (peek(0) >= 0 && (Text.alphanumeric(peek(0)) || peek(0) == '_')) {
            i++;
        }
        return text(start, i);
    }

    /** Whether the string being read ends here, advancing past its closing quotes. */
    boolean closes(boolean block, StringBuilder value) {
        if (!block) {
            i++;
            return true;
        }
        if (peek(1) != '"' || peek(2) != '"') {
            return false;
        }
        // A raw string or text block may end in quotes: `""""` closes after the first.
        while (peek(3) == '"') {
            value.append('"');
            i++;
        }
        i += 3;
        return true;
    }

    /** A string: {@code "…"}, or a Java text block or Kotlin raw string between {@code """}. */
    void string() throws Unreadable {
        int at = line;
        boolean block = peek(1) == '"' && peek(2) == '"';
        i += block ? 3 : 1;
        // A Kotlin raw string has no escapes; a Java text block has.
        boolean escapes = !(block && kotlin);
        StringBuilder value = new StringBuilder();
        List<Token.Piece> pieces = new ArrayList<>();
        while (true) {
            int c = peek(0);
            if (c < 0 || (c == '\n' && !block)) {
                throw error(at, "unclosed string");
            } else if (c == '"' && closes(block, value)) {
                break;
            } else if (c == '\\' && escapes) {
                i++;
                int escaped = escape(at);
                if (escaped >= 0) {
                    value.appendCodePoint(escaped);
                }
            } else if (c == '$' && kotlin && peek(1) == '{') {
                pieces.add(new Token.Piece(false, value.toString()));
                value.setLength(0);
                pieces.add(new Token.Piece(true, template(at)));
            } else if (c == '$' && kotlin && peek(1) >= 0 && (Text.alphabetic(peek(1)) || peek(1) == '_')) {
                pieces.add(new Token.Piece(false, value.toString()));
                value.setLength(0);
                pieces.add(new Token.Piece(true, templateName()));
            } else {
                value.appendCodePoint(c);
                advance(1);
            }
        }
        String text = block && !kotlin ? textBlock(value.toString()) : value.toString();
        if (pieces.isEmpty()) {
            push(Token.Kind.STR, text, at);
        } else {
            pieces.add(new Token.Piece(false, text));
            pieces.removeIf(piece -> !piece.code() && piece.text().isEmpty());
            push(Token.Kind.TEMPLATE, "", List.copyOf(pieces), 0, at);
        }
    }

    /**
     * A Java text block's content: its opening line dropped, and the indentation its lines share (the closing
     * delimiter's line included) removed, as the compiler does. Indentation is measured in UTF-8 bytes, as Rust's
     * {@code str} lengths are.
     */
    static String textBlock(String value) {
        int newlineAt = value.indexOf('\n');
        String body = newlineAt < 0 ? "" : value.substring(newlineAt + 1);
        String[] lines = body.split("\n", -1);
        int last = lines.length - 1;
        int indent = -1;
        for (int index = 0; index < lines.length; index++) {
            if (!Text.blank(lines[index]) || index == last) {
                int own = Text.utf8Length(lines[index]) - Text.utf8Length(Text.trimStart(lines[index]));
                indent = indent < 0 ? own : Math.min(indent, own);
            }
        }
        List<String> kept = new ArrayList<>();
        for (String each : lines) {
            kept.add(Text.trimEnd(Text.fromByte(each, Math.max(indent, 0))));
        }
        return String.join("\n", kept);
    }

    /** Java's octal escape after its first digit. */
    int octal(int first) {
        int value = first - '0';
        while (value < OCTAL_STOP && peek(0) >= '0' && peek(0) <= '7') {
            value = value * OCTAL + (peek(0) - '0');
            i++;
        }
        return value;
    }

    /** A {@code \\uXXXX} escape after its {@code u}. */
    int unicode() {
        while (peek(0) == 'u') {
            i++;
        }
        int end = Math.min(i + UNICODE_DIGITS, chars.length);
        String digits = text(i, end);
        i += end - i;
        return IntegerLiterals.hexScalar(digits, REPLACEMENT);
    }

    /**
     * The character an escape sequence after {@code \} stands for, advancing past it; -1 for a text block's line
     * continuation.
     */
    int escape(int at) throws Unreadable {
        int c = peek(0);
        if (c < 0) {
            throw error(at, "unclosed literal");
        }
        advance(1);
        if (c == 'n') {
            return '\n';
        } else if (c == 't') {
            return '\t';
        } else if (c == 'r') {
            return '\r';
        } else if (c == 'b') {
            return BACKSPACE;
        } else if (c == 'f') {
            return FORM_FEED;
        } else if (c == 's') {
            return ' ';
        } else if (c >= '0' && c <= '7' && !kotlin) {
            return octal(c);
        } else if (c == 'u') {
            return unicode();
        } else if (c == '\n') {
            return -1;
        } else {
            return c;
        }
    }

    void character() throws Unreadable {
        int at = line;
        i++;
        int c = peek(0);
        if (c == '\\') {
            i++;
            escape(at);
        } else if (c == '\n' || c < 0) {
            throw error(at, "unclosed character literal");
        } else {
            i++;
        }
        if (peek(0) != '\'') {
            throw error(at, "unclosed character literal");
        }
        i++;
        push(Token.Kind.CHAR, "", at);
    }
}
