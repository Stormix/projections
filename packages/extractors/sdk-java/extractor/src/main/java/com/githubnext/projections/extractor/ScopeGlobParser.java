package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.ScopeGlob.Kind;
import com.githubnext.projections.extractor.ScopeGlob.Span;
import com.githubnext.projections.extractor.ScopeGlob.Token;
import com.githubnext.projections.extractor.ScopeGlob.UnparsedException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

/** A scope glob's tokens, as globset parses them (ScopeGlob). */
final class ScopeGlobParser {
    private final List<String> characters = new ArrayList<>();
    private final List<List<Token>> branches = new ArrayList<>();
    private final Deque<Integer> alternates = new ArrayDeque<>();
    private final ScopeGlobAlternates depth = new ScopeGlobAlternates();
    private int index;
    private String previous;
    private String current;

    ScopeGlobParser(String glob) {
        // The glob's characters as Unicode scalar values, as Rust iterates a string's chars.
        glob.codePoints().forEach(point -> characters.add(new String(Character.toChars(point))));
        branches.add(new ArrayList<>());
    }

    private String bump() {
        previous = current;
        current = peek();
        index++;
        return current;
    }

    private String peek() {
        return index < characters.size() ? characters.get(index) : null;
    }

    private List<Token> branch() {
        return branches.get(branches.size() - 1);
    }

    private void push(Token token) {
        branch().add(token);
    }

    private void pair() {
        push(Token.of(Kind.ZERO_OR_MORE));
        push(Token.of(Kind.ZERO_OR_MORE));
    }

    List<Token> parse() throws UnparsedException {
        for (String character = bump(); character != null; character = bump()) {
            depth.read(character);
            switch (character) {
                case "?" -> push(Token.of(Kind.ANY));
                case "*" -> star();
                case "[" -> klass();
                case "{" -> {
                    alternates.push(branches.size());
                    branches.add(new ArrayList<>());
                    depth.open();
                }
                case "}" -> {
                    if (alternates.isEmpty()) {
                        throw new UnparsedException();
                    }
                    depth.close();
                    int start = alternates.pop();
                    List<List<Token>> taken = new ArrayList<>(branches.subList(start, branches.size()));
                    branches.subList(start, branches.size()).clear();
                    push(new Token(Kind.ALTERNATES, "", false, null, taken));
                }
                case "\\" -> {
                    String escaped = bump();
                    if (escaped == null) {
                        throw new UnparsedException();
                    }
                    push(new Token(Kind.LITERAL, escaped, false, null, null));
                }
                default -> {
                    if (character.equals(",") && !alternates.isEmpty()) {
                        branches.add(new ArrayList<>());
                    } else {
                        push(new Token(Kind.LITERAL, character, false, null, null));
                    }
                }
            }
        }
        if (branches.size() > 1) {
            throw new UnparsedException();
        }
        return branches.get(0);
    }

    private void star() {
        String before = previous;
        if (!"*".equals(peek())) {
            push(Token.of(Kind.ZERO_OR_MORE));
            return;
        }
        bump();
        if (branch().isEmpty()) {
            String next = peek();
            if (next != null && !next.equals("/")) {
                pair();
            } else {
                push(Token.of(Kind.RECURSIVE_PREFIX));
                bump();
            }
            return;
        }
        if (!"/".equals(before) && (branches.size() <= 1 || (!",".equals(before) && !"{".equals(before)))) {
            pair();
            return;
        }
        boolean suffix;
        String next = peek();
        if (next == null) {
            bump();
            suffix = true;
        } else if ((next.equals(",") || next.equals("}")) && branches.size() >= 2) {
            suffix = true;
        } else if (next.equals("/")) {
            bump();
            suffix = false;
        } else {
            pair();
            return;
        }
        Token popped = branch().remove(branch().size() - 1);
        boolean recursive = popped.kind() == Kind.RECURSIVE_PREFIX || popped.kind() == Kind.RECURSIVE_SUFFIX;
        push(recursive ? popped : Token.of(suffix ? Kind.RECURSIVE_SUFFIX : Kind.RECURSIVE_ZERO_OR_MORE));
    }

    private void klass() throws UnparsedException {
        List<Span> ranges = new ArrayList<>();
        boolean negated = "!".equals(peek()) || "^".equals(peek());
        if (negated) {
            bump();
        }
        boolean first = true;
        boolean inRange = false;
        while (true) {
            String character = bump();
            if (character == null) {
                throw new UnparsedException();
            }
            if (character.equals("]") && !first) {
                break;
            }
            if (character.equals("]")) {
                ranges.add(new Span("]", "]"));
            } else if (character.equals("-") && first) {
                ranges.add(new Span("-", "-"));
            } else if (character.equals("-") && inRange) {
                ranges.set(ranges.size() - 1, extended(ranges.get(ranges.size() - 1), "-"));
                inRange = false;
            } else if (character.equals("-")) {
                inRange = true;
            } else if (inRange) {
                ranges.set(ranges.size() - 1, extended(ranges.get(ranges.size() - 1), character));
                inRange = false;
            } else {
                ranges.add(new Span(character, character));
            }
            first = false;
        }
        if (inRange) {
            ranges.add(new Span("-", "-"));
        }
        push(new Token(Kind.CLASS, "", negated, ranges, null));
    }

    private static Span extended(Span span, String end) throws UnparsedException {
        if (end.codePointAt(0) < span.from().codePointAt(0)) {
            throw new UnparsedException();
        }
        return new Span(span.from(), end);
    }
}
