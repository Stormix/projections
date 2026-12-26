package com.githubnext.projections.extractors.jpa;

/**
 * Why a source can't be read or parsed, at a line of it: {@code Cannot parse Broken.java at line 2: unclosed string}.
 * The parser also throws it to back out of an expression it doesn't read, so it records no stack.
 */
final class Unreadable extends Exception {
    private static final long serialVersionUID = 1L;

    /** {@code read} for a token the lexer can't read, {@code parse} for a declaration the parser can't. */
    private final String step;
    private final String path;
    private final int line;
    private final String reason;

    Unreadable(String step, String path, int line, String reason) {
        super("Cannot " + step + " " + path + " at line " + line + ": " + reason, null, false, false);
        this.step = step;
        this.path = path;
        this.line = line;
        this.reason = reason;
    }

    String step() {
        return step;
    }

    String path() {
        return path;
    }

    int line() {
        return line;
    }

    /** What's wrong, without where. */
    String reason() {
        return reason;
    }
}
