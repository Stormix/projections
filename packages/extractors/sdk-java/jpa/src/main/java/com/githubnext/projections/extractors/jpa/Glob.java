package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * A pattern in the Rust SDK's glob grammar, matched whole as Rust's {@code regex} matches the expression it compiles
 * to: {@code **}{@code /} any folders, none included ({@code (?:.*\/)?}); {@code **} any characters ({@code .*});
 * {@code *} any but {@code /} ({@code [^/]*}); {@code ?} one but {@code /} ({@code [^/]}); everything else itself. As in
 * Rust's {@code regex}, {@code .} matches any code point but a line feed. It matches in time linear in the path, as
 * Rust's {@code regex} does, by tracking every position in the pattern a prefix of the path can reach, never
 * backtracking.
 */
final class Glob {
    /** What one position of the pattern matches. */
    private enum Kind {
        /** One code point, itself. */
        LITERAL,
        /** One code point but {@code /} ({@code ?}). */
        ONE,
        /** Any code points but {@code /} ({@code *}). */
        SEGMENT,
        /** Any code points but a line feed ({@code **}). */
        ANY,
        /** Nothing, or code points but a line feed ending with {@code /} ({@code **}{@code /}). */
        FOLDERS,
    }

    private record Token(Kind kind, int codePoint) {}

    private final List<Token> tokens;

    private Glob(List<Token> tokens) {
        this.tokens = tokens;
    }

    /** {@code pattern} as a glob. */
    static Glob of(String pattern) {
        List<Token> tokens = new ArrayList<>();
        int[] points = pattern.codePoints().toArray();
        for (int at = 0; at < points.length; at++) {
            int point = points[at];
            if (point == '*' && at + 1 < points.length && points[at + 1] == '*') {
                at++;
                if (at + 1 < points.length && points[at + 1] == '/') {
                    at++;
                    tokens.add(new Token(Kind.FOLDERS, 0));
                } else {
                    tokens.add(new Token(Kind.ANY, 0));
                }
            } else if (point == '*') {
                tokens.add(new Token(Kind.SEGMENT, 0));
            } else if (point == '?') {
                tokens.add(new Token(Kind.ONE, 0));
            } else {
                tokens.add(new Token(Kind.LITERAL, point));
            }
        }
        return new Glob(List.copyOf(tokens));
    }

    /** Whether the glob matches the whole of {@code path}. */
    boolean matches(String path) {
        int size = tokens.size();
        // Before a token: at its start. Inside: within a FOLDERS token, past its start and before its closing slash.
        boolean[] before = new boolean[size + 1];
        boolean[] inside = new boolean[size];
        before[0] = true;
        close(before);
        int[] points = path.codePoints().toArray();
        for (int point : points) {
            boolean[] nextBefore = new boolean[size + 1];
            boolean[] nextInside = new boolean[size];
            for (int index = 0; index < size; index++) {
                step(index, point, before[index], inside[index], nextBefore, nextInside);
            }
            close(nextBefore);
            before = nextBefore;
            inside = nextInside;
        }
        return before[size];
    }

    /** What reading {@code point} at the token {@code index}, reached before it or inside it, reaches. */
    private void step(int index, int point, boolean atStart, boolean within, boolean[] before, boolean[] inside) {
        Token token = tokens.get(index);
        boolean reached = atStart || within;
        switch (token.kind()) {
            case LITERAL -> before[index + 1] |= atStart && point == token.codePoint();
            case ONE -> before[index + 1] |= atStart && point != '/';
            case SEGMENT -> before[index] |= atStart && point != '/';
            case ANY -> before[index] |= atStart && point != '\n';
            case FOLDERS -> {
                if (reached && point != '\n') {
                    inside[index] = true;
                    before[index + 1] |= point == '/';
                }
            }
        }
    }

    /** Adds to {@code before} the tokens it reaches reading nothing: past each that may match nothing. */
    private void close(boolean[] before) {
        for (int index = 0; index < tokens.size(); index++) {
            Kind kind = tokens.get(index).kind();
            boolean empty = kind == Kind.SEGMENT || kind == Kind.ANY || kind == Kind.FOLDERS;
            if (before[index] && empty) {
                before[index + 1] = true;
            }
        }
    }
}
