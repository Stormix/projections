package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.ScopeGlob.Kind;
import com.githubnext.projections.extractor.ScopeGlob.Span;
import com.githubnext.projections.extractor.ScopeGlob.Token;
import com.githubnext.projections.extractor.ScopeGlob.UnparsedException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.Collections;
import java.util.Deque;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * A scope glob as the automaton globset's regular expression is (ScopeGlob): matching runs every state at once, a byte
 * at a time, so it takes time linear in the path, whatever the glob, as Rust's regex does; a backtracking expression can
 * take exponential time.
 */
final class ScopeGlobAutomaton {
    private ScopeGlobAutomaton() {}

    /** The automaton of {@code tokens}: globset's regular expression for them, as states. */
    static Node compiled(List<Token> tokens) throws UnparsedException {
        return compiled(tokens, Node.DONE);
    }

    /**
     * A state of the automaton globset's regular expression is: one that steps over a byte in its set to {@code next},
     * one that goes on to {@code next} and {@code other} at once, or the end, where a path that has no bytes left
     * matches. Matching runs every state at once, a byte at a time, so it takes time linear in the path, whatever the
     * glob, as Rust's regex does; a backtracking expression can take exponential time.
     */
    static final class Node {
        static final Node DONE = new Node(null, null, null);

        final BitSet bytes;
        Node next;
        Node other;

        Node(BitSet bytes, Node next, Node other) {
            this.bytes = bytes;
            this.next = next;
            this.other = other;
        }

        static Node step(BitSet bytes, Node next) {
            return new Node(bytes, next, null);
        }

        static Node split(Node next, Node other) {
            return new Node(null, next, other);
        }

        /** Any number of bytes in {@code bytes}, then {@code next}. */
        static Node any(BitSet bytes, Node next) {
            Node loop = split(null, next);
            loop.next = step(bytes, loop);
            return loop;
        }
    }

    private static final BitSet ALL = range(0x00, 0xff);
    private static final BitSet SLASH = range('/', '/');
    private static final BitSet NOT_SLASH = complement(SLASH);

    private static BitSet range(int from, int to) {
        BitSet bytes = new BitSet(256);
        bytes.set(from, to + 1);
        return bytes;
    }

    private static BitSet complement(BitSet bytes) {
        BitSet complement = range(0x00, 0xff);
        complement.andNot(bytes);
        return complement;
    }

    /** The automaton of {@code tokens}, then {@code next}: globset's regular expression for them, as states. */
    private static Node compiled(List<Token> tokens, Node next) throws UnparsedException {
        Node at = next;
        for (int index = tokens.size() - 1; index >= 0; index--) {
            at = compiled(tokens.get(index), at);
        }
        return at;
    }

    private static Node compiled(Token token, Node next) throws UnparsedException {
        return switch (token.kind()) {
            case LITERAL -> {
                byte[] bytes = token.character().getBytes(StandardCharsets.UTF_8);
                Node at = next;
                for (int index = bytes.length - 1; index >= 0; index--) {
                    at = Node.step(range(bytes[index] & 0xff, bytes[index] & 0xff), at);
                }
                yield at;
            }
            case ANY -> Node.step(NOT_SLASH, next);
            case ZERO_OR_MORE -> Node.any(NOT_SLASH, next);
            // (?:/?|.*/)
            case RECURSIVE_PREFIX -> Node.split(
                    Node.split(Node.step(SLASH, next), next), Node.any(ALL, Node.step(SLASH, next)));
            // /.*
            case RECURSIVE_SUFFIX -> Node.step(SLASH, Node.any(ALL, next));
            // (?:/|/.*/)
            case RECURSIVE_ZERO_OR_MORE -> Node.split(
                    Node.step(SLASH, next), Node.step(SLASH, Node.any(ALL, Node.step(SLASH, next))));
            case CLASS -> Node.step(members(token), next);
            case ALTERNATES -> {
                List<Node> parts = new ArrayList<>();
                for (List<Token> branch : token.branches()) {
                    if (expresses(branch)) {
                        parts.add(compiled(branch, next));
                    }
                }
                Node at = parts.isEmpty() ? next : parts.get(parts.size() - 1);
                for (int index = parts.size() - 2; index >= 0; index--) {
                    at = Node.split(parts.get(index), at);
                }
                yield at;
            }
        };
    }

    /**
     * Whether {@code tokens} write anything of globset's regular expression: a branch that writes nothing is left out of
     * its alternation, so it never matches the empty path.
     */
    private static boolean expresses(List<Token> tokens) {
        for (Token token : tokens) {
            if (token.kind() != Kind.ALTERNATES || token.branches().stream().anyMatch(ScopeGlobAutomaton::expresses)) {
                return true;
            }
        }
        return false;
    }

    /**
     * The bytes a class matches, as globset writes it: each character's UTF-8 bytes, and a range from one character to
     * another as the first's bytes, a range from its last byte to the second's first, and the second's other bytes.
     */
    private static BitSet members(Token token) throws UnparsedException {
        BitSet bytes = new BitSet(256);
        for (Span span : token.ranges()) {
            byte[] from = span.from().getBytes(StandardCharsets.UTF_8);
            if (span.from().equals(span.to())) {
                for (byte value : from) {
                    bytes.set(value & 0xff);
                }
                continue;
            }
            byte[] to = span.to().getBytes(StandardCharsets.UTF_8);
            for (int index = 0; index < from.length - 1; index++) {
                bytes.set(from[index] & 0xff);
            }
            int low = from[from.length - 1] & 0xff;
            int high = to[0] & 0xff;
            if (high < low) {
                // An expression with this range doesn't compile.
                throw new UnparsedException();
            }
            bytes.set(low, high + 1);
            for (int index = 1; index < to.length; index++) {
                bytes.set(to[index] & 0xff);
            }
        }
        return token.negated() ? complement(bytes) : bytes;
    }

    /** Whether the automaton from {@code start} matches all of {@code path}. */
    static boolean matches(Node start, byte[] path) {
        Set<Node> current = closure(Set.of(start));
        for (byte value : path) {
            Set<Node> stepped = Collections.newSetFromMap(new IdentityHashMap<>());
            for (Node node : current) {
                if (node.bytes != null && node.bytes.get(value & 0xff)) {
                    stepped.add(node.next);
                }
            }
            if (stepped.isEmpty()) {
                return false;
            }
            current = closure(stepped);
        }
        return current.contains(Node.DONE);
    }

    /** {@code nodes} and every state they go on to without a byte. */
    private static Set<Node> closure(Set<Node> nodes) {
        Set<Node> closed = Collections.newSetFromMap(new IdentityHashMap<>());
        Deque<Node> pending = new ArrayDeque<>(nodes);
        while (!pending.isEmpty()) {
            Node node = pending.pop();
            if (!closed.add(node) || node.bytes != null || node == Node.DONE) {
                continue;
            }
            pending.push(node.next);
            pending.push(node.other);
        }
        return closed;
    }
}
