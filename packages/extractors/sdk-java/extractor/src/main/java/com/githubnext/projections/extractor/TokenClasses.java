package com.githubnext.projections.extractor;

import java.util.List;
import java.util.Map;

/**
 * The token estimator's character classes and the decisions its pre-tokenizer makes from them, a port of
 * packages/tokens/src/classes.rs and pieces.rs. A character's class is an {@code int}: one of the fixed classes, or
 * {@link #SCRIPT} plus the index of a letter's script in the weight table's {@code scripts}.
 */
final class TokenClasses {
    /** Token estimates' costs are thousandths of a token, and their ranges per mille of the estimate. */
    static final long MILLI_PER_TOKEN = 1000;

    /** The first code point past ASCII. */
    static final int FIRST_NON_ASCII = 0x80;

    /** No class: past the end of the text. */
    static final int NONE = -1;

    static final int UPPER = 0;
    static final int LOWER = 1;
    static final int DIGIT = 2;
    static final int SPACE = 3;
    static final int BLANK = 4;
    static final int NEWLINE = 5;
    static final int PUNCT = 6;
    static final int CJK = 7;
    static final int EMOJI = 8;

    /** The first script's class; each script's follows it, in the order of {@code scripts}. */
    static final int SCRIPT = 9;

    /** The fixed tables' names, by their index; each script's table follows them, in the order of {@code scripts}. */
    static final List<String> FIXED_TABLES = List.of(
            "spaces", "newlines", "lower", "capitalized", "upper", "common", "prefix", "digits", "punct", "breaks",
            "cjk", "emoji");

    static final int SPACES_TABLE = 0;
    static final int NEWLINES_TABLE = 1;
    static final int LOWER_TABLE = 2;
    static final int CAPITALIZED_TABLE = 3;
    static final int UPPER_TABLE = 4;
    static final int COMMON_TABLE = 5;
    static final int PREFIX_TABLE = 6;
    static final int DIGITS_TABLE = 7;
    static final int PUNCT_TABLE = 8;
    static final int BREAKS_TABLE = 9;
    static final int CJK_TABLE = 10;
    static final int EMOJI_TABLE = 11;

    /** The classes a table's {@code classes} ranges name, besides its scripts. */
    static final Map<String, Integer> NAMED = Map.of(
            "digit", DIGIT, "blank", BLANK, "newline", NEWLINE, "punct", PUNCT, "cjk", CJK, "emoji", EMOJI);

    /**
     * A cost term: a table, by its index, read at a length.
     *
     * @param table the table's index
     * @param length the length it is read at
     */
    record Term(int table, int length) {}

    /**
     * One piece of text and the cost terms it reads.
     *
     * @param text the piece
     * @param terms the terms it reads
     */
    record Piece(String text, List<Term> terms) {}

    private TokenClasses() {}

    /** The class of the letters of script {@code index}. */
    static int ofScript(int index) {
        return SCRIPT + index;
    }

    /** The index of a letter's script, or -1 for any other class. */
    static int scriptOf(int c) {
        return isScript(c) ? c - SCRIPT : -1;
    }

    static boolean isLetter(int c) {
        return c == UPPER || c == LOWER || isScript(c);
    }

    static boolean isLower(int c) {
        return c == LOWER || isScript(c);
    }

    static boolean isWhitespace(int c) {
        return c == SPACE || c == BLANK || c == NEWLINE;
    }

    private static boolean isScript(int c) {
        return c >= SCRIPT;
    }

    /**
     * Whether a blank joins the piece after it, as o200k's pattern joins it: a space joins a word, punctuation, CJK or
     * emoji (digits take none), and any other blank, such as a tab, joins a word as its prefix.
     */
    static boolean joins(int blank, int next) {
        if (blank == SPACE) {
            return isLetter(next) || next == PUNCT || next == CJK || next == EMOJI;
        } else if (blank == BLANK) {
            return isLetter(next);
        } else {
            return false;
        }
    }

    /** The table a run of one class reads. */
    static int runTable(int c) {
        return switch (c) {
            case DIGIT -> DIGITS_TABLE;
            case CJK -> CJK_TABLE;
            case EMOJI -> EMOJI_TABLE;
            default -> PUNCT_TABLE;
        };
    }

    /**
     * A word's ASCII letters by its shape: lowercase, uppercase, capitalized, or an uppercase run before a capitalized
     * word ({@code HTTPServer} costs as {@code HTTP} and {@code Server}).
     */
    static List<Term> wordTerms(int uppers, int lowers) {
        if (uppers == 0) {
            return List.of(new Term(LOWER_TABLE, lowers));
        } else if (lowers == 0) {
            return List.of(new Term(UPPER_TABLE, uppers));
        } else if (uppers == 1) {
            return List.of(new Term(CAPITALIZED_TABLE, 1 + lowers));
        } else {
            return List.of(new Term(UPPER_TABLE, uppers - 1), new Term(CAPITALIZED_TABLE, 1 + lowers));
        }
    }
}
