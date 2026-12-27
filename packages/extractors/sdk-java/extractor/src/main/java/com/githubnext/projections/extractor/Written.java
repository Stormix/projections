package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.domains.Api;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;

/**
 * A declaration's written form ({@code api/v0}'s {@code data.written}, docs/design/signature-pieces.md), built a
 * fragment at a time, so {@link #signature()} and {@link #fragments()} come from the same calls and always agree: its
 * text as its language writes it, as ordered fragments that join to exactly {@code data.signature}.
 */
public final class Written {
    private final List<Api.WrittenFragment> fragments = new ArrayList<>();

    /** An empty written form. */
    public Written() {}

    /**
     * Appends {@code text}, belonging to the {@code contract} structure {@code of} (a JSON Pointer) and of kind
     * {@code kind}. Empty text appends nothing.
     *
     * @param text the fragment's text
     * @param of the JSON Pointer of the {@code contract} structure it belongs to, or null for none
     * @param kind what it is, lexically, such as {@code keyword}, {@code name} or {@code type}, or null for nothing
     * @return this written form, to push the next fragment
     */
    public Written push(String text, String of, String kind) {
        Objects.requireNonNull(text, "text");
        if (!text.isEmpty()) {
            fragments.add(new Api.WrittenFragment().text(text).of(of).kind(kind));
        }
        return this;
    }

    /**
     * Appends {@code text}, belonging to no structure and of no kind. Empty text appends nothing.
     *
     * @param text the fragment's text
     * @return this written form, to push the next fragment
     */
    public Written push(String text) {
        return push(text, null, null);
    }

    /**
     * The declaration's text: the fragments' texts joined, {@code data.signature}.
     *
     * @return the text
     */
    public String signature() {
        return text(fragments);
    }

    /**
     * The fragments so far, in order: {@code data.written}.
     *
     * @return a read-only view of them
     */
    public List<Api.WrittenFragment> fragments() {
        return Collections.unmodifiableList(fragments);
    }

    /**
     * A written form's text: every fragment's joined.
     *
     * @param fragments the written form's fragments, in order
     * @return the fragments' texts joined
     */
    public static String text(List<Api.WrittenFragment> fragments) {
        return text(fragments, null);
    }

    /**
     * A written form's text: only the fragments that belong to the structure whose JSON Pointer is {@code of} (whose
     * {@code of} is that pointer or one inside it), or every fragment's when {@code of} is null.
     *
     * @param fragments the written form's fragments, in order
     * @param of the JSON Pointer of a {@code contract} structure, or null for the whole text
     * @return the fragments' texts joined
     */
    public static String text(List<Api.WrittenFragment> fragments, String of) {
        Objects.requireNonNull(fragments, "fragments");
        StringBuilder text = new StringBuilder();
        for (Api.WrittenFragment fragment : fragments) {
            if (of == null || belongsTo(fragment.of(), of)) {
                text.append(fragment.text());
            }
        }
        return text.toString();
    }

    /** Whether a fragment belonging to {@code of} belongs to {@code structure}: that pointer, or one inside it. */
    private static boolean belongsTo(String of, String structure) {
        return of != null
                && of.startsWith(structure)
                && (of.length() == structure.length() || of.charAt(structure.length()) == '/');
    }
}
