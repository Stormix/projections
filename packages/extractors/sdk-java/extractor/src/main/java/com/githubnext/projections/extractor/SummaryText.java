package com.githubnext.projections.extractor;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;

/**
 * The text a failure's summary is made of: an exception's own words without its cause's or a failed tool's whole
 * message, on well-formed characters and bounded, so a shared summary never repeats what a tool wrote.
 */
final class SummaryText {
    /** The marks besides white space that may separate a message's own words from its cause's message. */
    private static final String SEPARATORS = ":;,-";

    private SummaryText() {}

    /** {@code text} as a summary says it: on well-formed characters, and bounded. */
    static String summarized(String text) {
        return bounded(wellFormed(text));
    }

    /** What {@code error}'s message says of its own: without its cause's message, or a failed tool's whole one. */
    static String own(Throwable error, String toolMessage) {
        return without(ownWords(messageOf(error).strip(), error.getCause()), toolMessage);
    }

    /**
     * {@code message} without {@code cause}'s message when it ends with it whole, after nothing or a separator (white
     * space, {@code :}, {@code ;}, {@code ,} or {@code -}): the chain says it next. What's left loses its trailing
     * separators. Words that only end as the cause's message does are the author's own.
     */
    static String ownWords(String message, Throwable cause) {
        String causeSaid = cause == null ? "" : messageOf(cause).strip();
        if (causeSaid.isEmpty() || !message.endsWith(causeSaid)) {
            return message;
        }
        String before = message.substring(0, message.length() - causeSaid.length());
        if (!before.isEmpty() && !separator(before.charAt(before.length() - 1))) {
            return message;
        }
        int end = before.length();
        while (end > 0 && separator(before.charAt(end - 1))) {
            end--;
        }
        return before.substring(0, end);
    }

    private static boolean separator(char character) {
        return Character.isWhitespace(character) || SEPARATORS.indexOf(character) >= 0;
    }

    /** The whole message of the first {@link ToolException} in {@code error}'s causes, trimmed; empty when none. */
    static String wholeToolMessageIn(Throwable error) {
        Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Throwable at = error; at != null && seen.size() < Limits.MAX_FAILURE_CAUSES && seen.add(at); at = at.getCause()) {
            if (at instanceof ToolException) {
                return messageOf(at).strip();
            }
        }
        return "";
    }

    /**
     * {@code message} without {@code whole}, a failed tool's whole message: cut back to where it starts, at the
     * message's start or after {@code ": "} or {@code (}, wherever it does, then without trailing separators. A message
     * that quotes only part of what the tool wrote is the author's own text.
     */
    static String without(String message, String whole) {
        if (whole.isEmpty()) {
            return message;
        }
        for (int at = message.indexOf(whole); at >= 0; at = message.indexOf(whole, at + 1)) {
            String before = message.substring(0, at);
            if (before.isEmpty() || before.endsWith(": ") || before.endsWith("(")) {
                int end = before.length();
                while (end > 0 && (separator(before.charAt(end - 1)) || before.charAt(end - 1) == '(')) {
                    end--;
                }
                return before.substring(0, end);
            }
        }
        return message;
    }

    /** {@code error}'s message; nothing when it has none or reading it throws, so the failure is still reported. */
    static String messageOf(Throwable error) {
        try {
            String message = error.getMessage();
            return message == null ? "" : message;
        } catch (RuntimeException unreadable) {
            return "";
        }
    }

    /** {@code text} with a lone surrogate, which JSON can't write, as U+FFFD. */
    static String wellFormed(String text) {
        StringBuilder formed = new StringBuilder(text.length());
        for (int at = 0; at < text.length(); ) {
            int point = text.codePointAt(at);
            formed.appendCodePoint(Character.isSurrogate((char) point) && point <= Character.MAX_VALUE ? '\uFFFD' : point);
            at += Character.charCount(point);
        }
        return formed.toString();
    }

    /**
     * {@code text} when it has at most {@link Limits#MAX_SUMMARY_CHARS} characters, else at most that many of them
     * followed by an ellipsis. A cut inside a word keeps none of that word: a URL cut before its {@code @host} would keep
     * credentials no redaction can recognize.
     */
    static String bounded(String text) {
        int[] points = text.codePoints().toArray();
        if (points.length <= Limits.MAX_SUMMARY_CHARS) {
            return text;
        }
        int end = Limits.MAX_SUMMARY_CHARS;
        while (end > 0 && !Character.isWhitespace(points[end])) {
            end--;
        }
        return new String(points, 0, end).stripTrailing() + "\u2026";
    }
}
