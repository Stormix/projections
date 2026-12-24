package com.githubnext.projections.extractor;

import java.util.ArrayList;
import java.util.BitSet;
import java.util.List;

/**
 * An anchor's glob in the shared grammar: {@code *} within a folder, {@code **} across folders ({@code **}{@code /} any
 * folders, none included), {@code ?} one character, never a {@code /}; everything else itself. Matching runs every
 * state at once, a character at a time, so it takes time linear in the path, whatever the glob; a backtracking
 * expression can take exponential time on a path it doesn't match.
 */
final class AnchorGlob {
    /** What a step of the glob does with a character. */
    private enum Kind {
        /** This one character. */
        LITERAL,
        /** One character other than {@code /}. */
        ONE,
        /** Any characters other than {@code /}, or none. */
        STAR,
        /** Any characters, or none. */
        ANY,
        /** Nothing: goes on to the next step, or past the {@code **}{@code /} it starts. */
        FOLDERS,
    }

    private record Step(Kind kind, int character) {}

    /** The steps past a {@link Kind#FOLDERS} step that skipping its folders goes to: its any-characters and its slash. */
    private static final int FOLDERS_SKIP = 3;

    private final List<Step> steps;

    private AnchorGlob(List<Step> steps) {
        this.steps = steps;
    }

    /** {@code pattern}'s glob. */
    static AnchorGlob of(String pattern) {
        List<Step> steps = new ArrayList<>();
        int index = 0;
        while (index < pattern.length()) {
            int character = pattern.codePointAt(index);
            index += Character.charCount(character);
            if (character == '*' && pattern.startsWith("*/", index)) {
                index += 2;
                steps.add(new Step(Kind.FOLDERS, 0));
                steps.add(new Step(Kind.ANY, 0));
                steps.add(new Step(Kind.LITERAL, '/'));
            } else if (character == '*' && pattern.startsWith("*", index)) {
                index++;
                steps.add(new Step(Kind.ANY, 0));
            } else if (character == '*') {
                steps.add(new Step(Kind.STAR, 0));
            } else if (character == '?') {
                steps.add(new Step(Kind.ONE, 0));
            } else {
                steps.add(new Step(Kind.LITERAL, character));
            }
        }
        return new AnchorGlob(steps);
    }

    /** Whether the glob matches the whole of {@code path}. */
    boolean matches(String path) {
        BitSet states = new BitSet(steps.size() + 1);
        enter(states, 0);
        int index = 0;
        while (index < path.length() && !states.isEmpty()) {
            int character = path.codePointAt(index);
            index += Character.charCount(character);
            BitSet next = new BitSet(steps.size() + 1);
            for (int state = states.nextSetBit(0); state >= 0 && state < steps.size(); state = states.nextSetBit(state + 1)) {
                advance(next, state, character);
            }
            states = next;
        }
        return states.get(steps.size());
    }

    /** Adds to {@code next} where step {@code state} goes over {@code character}, if it takes it. */
    private void advance(BitSet next, int state, int character) {
        Step step = steps.get(state);
        boolean folder = character != '/';
        if (step.kind() == Kind.LITERAL && step.character() == character || step.kind() == Kind.ONE && folder) {
            enter(next, state + 1);
        } else if (step.kind() == Kind.STAR && folder || step.kind() == Kind.ANY) {
            enter(next, state);
        }
    }

    /** Adds {@code state} to {@code states}, with every state it goes on to without taking a character. */
    private void enter(BitSet states, int state) {
        if (states.get(state)) {
            return;
        }
        states.set(state);
        if (state == steps.size()) {
            return;
        }
        Kind kind = steps.get(state).kind();
        if (kind == Kind.FOLDERS) {
            enter(states, state + 1);
            enter(states, state + FOLDERS_SKIP);
        } else if (kind == Kind.STAR || kind == Kind.ANY) {
            enter(states, state + 1);
        }
    }
}
