package com.githubnext.projections.extractors.jpa;

import java.util.ArrayList;
import java.util.List;

/**
 * A parser that skims Java and Kotlin source for what a JPA mapping declares: packages, imports, type declarations,
 * their annotations, fields and enum constants. It reads declarations, not statements: method bodies, initializers and
 * other expressions are skipped by balancing brackets, so source it doesn't fully understand still parses.
 *
 * <p>Its methods are split, as the Rust crate's parser is split into modules, across a chain of classes, each holding
 * one part of the grammar and extending the parts it reads with: this class's tokens and brackets, then
 * {@link TypeArguments}, {@link AnnotationArguments}, {@link Expressions}, {@link TypeReferences}, {@link JavaMembers},
 * {@link JavaDeclarations}, {@link KotlinMembers}, {@link KotlinDeclarations} and {@link Declarations}, the whole file.
 */
abstract class Parser {
    final List<Token> t;

    int i;

    final String path;

    final boolean kotlin;

    /** Annotations and modifiers before a declaration. */
    record Prefix(List<Annotation> annotations, List<String> modifiers) {
        Prefix() {
            this(new ArrayList<>(), new ArrayList<>());
        }

        /** What is waiting, and nothing waiting after. */
        Prefix take() {
            Prefix taken = new Prefix(new ArrayList<>(annotations), new ArrayList<>(modifiers));
            clear();
            return taken;
        }

        void clear() {
            annotations.clear();
            modifiers.clear();
        }
    }

    Parser(List<Token> tokens, String path, boolean kotlin) {
        this.t = tokens;
        this.path = path;
        this.kotlin = kotlin;
    }

    /** Parses one Java ({@code kotlin} false) or Kotlin source file. */
    static Unit parse(String source, String path, boolean kotlin) throws Unreadable {
        return new Declarations(Lexer.lex(source, path, kotlin), path, kotlin).unit();
    }


    final Token tok() {
        return tokAt(0);
    }

    final Token tokAt(int offset) {
        int at = i + offset;
        return at < t.size() ? t.get(at) : null;
    }

    final boolean atEnd() {
        return i >= t.size();
    }

    final boolean at(int c) {
        return atOffset(0, c);
    }

    final boolean atOffset(int offset, int c) {
        Token token = tokAt(offset);
        return token != null && token.is(c);
    }

    final String ident() {
        return identAt(0);
    }

    final String identAt(int offset) {
        Token token = tokAt(offset);
        return token != null && token.kind() == Token.Kind.IDENT ? token.text() : null;
    }

    final boolean atWord(String word) {
        return word.equals(ident());
    }

    /** Whether a line break precedes the current token (or the source ended). */
    final boolean atNewline() {
        return i >= t.size() || t.get(i).newline();
    }

    final int line() {
        if (i < t.size()) {
            return t.get(i).line();
        } else if (!t.isEmpty()) {
            return t.get(t.size() - 1).line();
        } else {
            return 1;
        }
    }

    final void bump() {
        i++;
    }

    final boolean eat(int c) {
        boolean found = at(c);
        if (found) {
            bump();
        }
        return found;
    }

    final Unreadable error(String message) {
        return errorAt(line(), message);
    }

    /** A failure to parse at {@code line}. */
    final Unreadable errorAt(int line, String message) {
        return new Unreadable("parse", path, line, message);
    }

    final void expect(int c) throws Unreadable {
        if (!eat(c)) {
            throw error("expected `" + Character.toString(c) + "`");
        }
    }

    final String expectIdent() throws Unreadable {
        String name = ident();
        if (name == null) {
            throw error("expected a name");
        }
        bump();
        return name;
    }

    /** A dotted name: {@code jakarta.persistence.Entity}. */
    final List<String> dotted() throws Unreadable {
        List<String> path = new ArrayList<>();
        path.add(expectIdent());
        while (at('.') && identAt(1) != null) {
            bump();
            path.add(expectIdent());
        }
        return path;
    }

    /** Skips a bracketed group starting at {@code (}, {@code [} or <code>{</code>, nested groups included. */
    final void skipGroup() throws Unreadable {
        int start = line();
        StringBuilder stack = new StringBuilder();
        while (true) {
            Token token = tok();
            if (token == null) {
                throw errorAt(start, "unclosed bracket");
            }
            if (token.is('(')) {
                stack.append(')');
            } else if (token.is('[')) {
                stack.append(']');
            } else if (token.is('{')) {
                stack.append('}');
            } else if (token.is(')') || token.is(']') || token.is('}')) {
                int top = stack.length() == 0 ? -1 : stack.charAt(stack.length() - 1);
                if (stack.length() > 0) {
                    stack.setLength(stack.length() - 1);
                }
                if (top != token.punct()) {
                    throw error("unexpected `" + Character.toString(token.punct()) + "`");
                }
            }
            bump();
            if (stack.length() == 0) {
                return;
            }
        }
    }

    /** Skips type parameters or arguments starting at {@code <}; a {@code ->} inside isn't a closing bracket. */
    final void skipAngles() throws Unreadable {
        long depth = 0;
        while (true) {
            Token token = tok();
            if (token == null) {
                throw error("unclosed `<`");
            } else if (token.is('<')) {
                depth++;
            } else if (token.is('>')) {
                depth--;
            } else if (token.is('-') && atOffset(1, '>')) {
                bump();
            } else if (token.is('(') || token.is('[') || token.is('{')) {
                skipGroup();
                continue;
            }
            bump();
            if (depth == 0) {
                return;
            }
        }
    }

    /** The imports at the current token. */
    final List<Import> imports() throws Unreadable {
        List<Import> imports = new ArrayList<>();
        while (atWord("import")) {
            bump();
            if (!kotlin && atWord("static")) {
                bump();
            }
            String path = String.join(".", dotted());
            boolean wildcard = at('.') && atOffset(1, '*');
            if (wildcard) {
                i += 2;
            }
            String alias = null;
            if (kotlin && atWord("as") && !atNewline()) {
                bump();
                alias = expectIdent();
            }
            eat(';');
            imports.add(new Import(path, wildcard, alias));
        }
        return imports;
    }
}
