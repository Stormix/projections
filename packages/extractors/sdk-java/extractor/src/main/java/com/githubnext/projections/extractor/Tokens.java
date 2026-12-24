package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.TokenClasses.Piece;
import com.githubnext.projections.extractor.TokenClasses.Term;
import com.githubnext.projections.extractor.TokenEstimator.TokenCosts;
import com.githubnext.projections.extractor.TokenEstimator.TokenFamily;
import com.githubnext.projections.extractor.TokenEstimator.TokenRange;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonNumber;
import com.githubnext.projections.extractor.json.JsonString;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

/**
 * Token estimates: a port of the reference estimator (packages/tokens), which every SDK's estimates match. A version's
 * weight table decides everything an estimate depends on, and a version never changes, so an estimate pinned to one is
 * the same in every release.
 */
public final class Tokens {
    /** The token estimator versions this SDK ships, oldest first. */
    public static final List<String> ESTIMATORS = TokenEstimator.VERSIONS;

    private Tokens() {}

    /**
     * Estimates how many tokens a language model counts in {@code text}, with estimator version {@code version} and its
     * family {@code family}: the estimate, the range a real count is expected to fall in, and the version and family
     * that made it. The version is never implicit, so an estimate pinned to one is the same in every release;
     * {@code Request.estimateTokens} takes it from the definition's {@code tokens}.
     *
     * @param text the text
     * @param version the estimator version, one of {@link #ESTIMATORS}
     * @param family the family to estimate for, such as {@code o200k}, or null for the version's default
     * @return the estimate
     * @throws IllegalArgumentException the version or family is unknown
     */
    public static TokenEstimate estimate(String text, String version, String family) {
        Objects.requireNonNull(text, "text");
        TokenEstimator table = TokenEstimator.of(version);
        TokenFamily column = table.family(family);
        List<Piece> pieces = TokenPieces.split(text, table);
        boolean empty = text.isEmpty();
        long estimate = rounded(pieces, column, empty);
        TokenRange range = column.range() == null
                ? spanned(table, column, pieces, empty)
                : scaled(estimate, column.range());
        return new TokenEstimate(estimate, range.low(), range.high(), table.version(), column.name());
    }

    /**
     * The pieces a version's pre-tokenizer splits {@code text} into, each {@code [text, [[table, length], …]]}: the
     * shared cases'.
     */
    static JsonArray pieces(String text, String version) {
        TokenEstimator table = TokenEstimator.of(version);
        List<String> names = new ArrayList<>(TokenClasses.FIXED_TABLES);
        names.addAll(table.scripts());
        JsonArray pieces = new JsonArray();
        for (Piece piece : TokenPieces.split(text, table)) {
            JsonArray terms = new JsonArray();
            for (Term term : piece.terms()) {
                terms.add(new JsonArray(List.of(JsonString.of(names.get(term.table())), JsonNumber.of(term.length()))));
            }
            pieces.add(new JsonArray(List.of(JsonString.of(piece.text()), terms)));
        }
        return pieces;
    }

    /**
     * What a piece of {@code length} costs: nothing when empty, its entry, or the last entry and {@code beyond} per
     * character past it.
     */
    private static long cost(TokenCosts costs, int length) {
        long[] lengths = costs.lengths();
        if (length == 0) {
            return 0;
        } else if (length <= lengths.length) {
            return lengths[length - 1];
        } else {
            return lengths[lengths.length - 1] + costs.beyond() * (length - lengths.length);
        }
    }

    /** The pieces' costs in a column, rounded to the nearest token; at least one unless the text is empty. */
    private static long rounded(List<Piece> pieces, TokenFamily column, boolean empty) {
        if (empty) {
            return 0;
        }
        long milli = 0;
        for (Piece piece : pieces) {
            for (Term term : piece.terms()) {
                milli += cost(column.costs().get(term.table()), term.length());
            }
        }
        return Math.max(1, (milli + TokenClasses.MILLI_PER_TOKEN / 2) / TokenClasses.MILLI_PER_TOKEN);
    }

    /**
     * A measured range around an estimate: the low end rounded down but at least one token for any text, the high end
     * up.
     */
    private static TokenRange scaled(long estimate, TokenRange range) {
        long milli = TokenClasses.MILLI_PER_TOKEN;
        return new TokenRange(
                Math.max(estimate * range.low() / milli, Math.min(estimate, 1)),
                (estimate * range.high() + milli - 1) / milli);
    }

    /** The range of a family that spans others: from the lowest to the highest end of their ranges. */
    private static TokenRange spanned(TokenEstimator table, TokenFamily column, List<Piece> pieces, boolean empty) {
        long low = Long.MAX_VALUE;
        long high = Long.MIN_VALUE;
        for (String name : column.spans() == null ? List.<String>of() : column.spans()) {
            TokenFamily spanned = table.family(name);
            if (spanned.range() == null) {
                throw new IllegalStateException("token estimator " + table.version() + ": " + name + " has no range");
            }
            TokenRange range = scaled(rounded(pieces, spanned, empty), spanned.range());
            low = Math.min(low, range.low());
            high = Math.max(high, range.high());
        }
        if (low > high) {
            throw new IllegalStateException(
                    "token estimator " + table.version() + ": " + column.name() + " spans no family");
        }
        return new TokenRange(low, high);
    }
}
