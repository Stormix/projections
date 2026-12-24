package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.TokenClasses.Piece;
import com.githubnext.projections.extractor.TokenClasses.Term;
import java.util.ArrayList;
import java.util.List;
import java.util.function.IntPredicate;

/**
 * The token estimator's pre-tokenizer, a port of packages/tokens/src/pieces.rs: splits text into the pieces the
 * reference makes, each with the cost terms it reads.
 */
final class TokenPieces {
    private final String text;
    private final TokenEstimator table;

    /** Where each code point starts in the text, in UTF-16 code units, and then the text's length. */
    private final int[] starts;

    /** Each code point's class. */
    private final int[] classes;

    private final List<Piece> pieces = new ArrayList<>();

    private TokenPieces(String text, TokenEstimator table) {
        this.text = text;
        this.table = table;
        int count = text.codePointCount(0, text.length());
        this.starts = new int[count + 1];
        this.classes = new int[count];
        int at = 0;
        for (int index = 0; index < count; index++) {
            starts[index] = at;
            // A lone surrogate is a code point of its own, as JavaScript's and the reference's readers take it.
            int code = text.codePointAt(at);
            classes[index] = table.classOf(code);
            at += Character.charCount(code);
        }
        starts[count] = text.length();
    }

    /** Splits text into the pieces the reference pre-tokenizer makes. */
    static List<Piece> split(String text, TokenEstimator table) {
        TokenPieces splitter = new TokenPieces(text, table);
        int index = 0;
        while (index < splitter.classes.length) {
            index = splitter.next(index);
        }
        return splitter.pieces;
    }

    /** Emits the piece at {@code index} and returns where the next one starts. */
    private int next(int index) {
        int c = classes[index];
        if (TokenClasses.isWhitespace(c)) {
            return whitespace(index);
        } else if (TokenClasses.isLetter(c)) {
            return word(index, index, false);
        } else if (c == TokenClasses.PUNCT && TokenClasses.isLetter(at(index + 1))) {
            return word(index, index + 1, true);
        } else {
            return runPiece(index, index);
        }
    }

    /** The class at {@code index}, or {@link TokenClasses#NONE} past the end. */
    private int at(int index) {
        return index < classes.length ? classes[index] : TokenClasses.NONE;
    }

    private int run(int start, IntPredicate belongs) {
        int end = start;
        while (end < classes.length && belongs.test(classes[end])) {
            end++;
        }
        return end;
    }

    private String text(int start, int end) {
        return text.substring(starts[start], starts[end]);
    }

    private void emit(int start, int end, List<Term> terms) {
        List<Term> read = new ArrayList<>();
        for (Term term : terms) {
            if (term.length() > 0) {
                read.add(term);
            }
        }
        pieces.add(new Piece(text(start, end), List.copyOf(read)));
    }

    private int runPiece(int from, int start) {
        int c = classes[start];
        int end = run(start, other -> other == c);
        int breaksEnd = c == TokenClasses.PUNCT ? run(end, other -> other == TokenClasses.NEWLINE) : end;
        emit(from, breaksEnd, List.of(
                new Term(TokenClasses.runTable(c), end - start), new Term(TokenClasses.BREAKS_TABLE, breaksEnd - end)));
        return breaksEnd;
    }

    private int word(int from, int start, boolean prefixed) {
        int uppersEnd = run(start, c -> c == TokenClasses.UPPER);
        int end = TokenClasses.isLower(at(uppersEnd)) ? run(uppersEnd, TokenClasses::isLower) : uppersEnd;
        List<Term> terms = new ArrayList<>();
        if (prefixed) {
            terms.add(new Term(TokenClasses.PREFIX_TABLE, 1));
        }
        // The script the table's `scripts` lists last among the word's letters.
        int script = -1;
        for (int index = start; index < end; index++) {
            script = Math.max(script, TokenClasses.scriptOf(classes[index]));
        }
        if (table.common().contains(text(start, end))) {
            terms.add(new Term(TokenClasses.COMMON_TABLE, 1));
        } else if (script >= 0) {
            terms.add(new Term(TokenClasses.FIXED_TABLES.size() + script, end - start));
        } else {
            terms.addAll(TokenClasses.wordTerms(uppersEnd - start, end - uppersEnd));
        }
        emit(from, end, terms);
        return end;
    }

    private int whitespace(int start) {
        int end = run(start, TokenClasses::isWhitespace);
        int lastBreak = end - 1;
        while (lastBreak >= start && classes[lastBreak] != TokenClasses.NEWLINE) {
            lastBreak--;
        }
        if (lastBreak >= start) {
            emit(start, lastBreak + 1, List.of(new Term(TokenClasses.NEWLINES_TABLE, lastBreak + 1 - start)));
            return lastBreak + 1;
        }
        int last = end - 1;
        int blank = classes[last];
        int next = at(end);
        if (next == TokenClasses.NONE || !TokenClasses.joins(blank, next)) {
            emit(start, end, List.of(new Term(TokenClasses.SPACES_TABLE, end - start)));
            return end;
        }
        if (last > start) {
            emit(start, last, List.of(new Term(TokenClasses.SPACES_TABLE, last - start)));
        }
        if (TokenClasses.isLetter(next)) {
            return word(last, end, blank == TokenClasses.BLANK);
        } else {
            return runPiece(last, end);
        }
    }
}
