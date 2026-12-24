package com.githubnext.projections.extractor;

import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.json.JsonValue;
import com.githubnext.projections.extractor.schema.Presence;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/**
 * What the extractor found of its subject: the anchors {@link Request#subjectExists} and {@link Request#subjectMatches}
 * checked, and what {@link Request#finish} reports of them, its {@code missingInputs} and {@code presence}.
 */
final class Subject {
    private final TreeSet<String> missing = new TreeSet<>(ByteOrder.COMPARATOR);
    private boolean checked;
    private boolean found;

    /** Whether a repository-relative {@code path} is within {@code scope}, when it declares one. */
    static boolean inScope(List<String> scope, String path) {
        return scope == null || scope.stream().anyMatch(entry -> path.equals(entry) || path.startsWith(entry + "/"));
    }

    /**
     * Fails unless {@code path}, an anchor's repository-relative path, is within the declared scope. An anchor outside
     * a declared scope is an error, not absence: the revision's files there aren't listed. It is in the scope when
     * {@code scope} or {@code declared} holds it, the latter matched as the runner matches its globs, so an anchor a glob
     * declares is absent at a revision that lacks it.
     */
    static void requireInScope(String path, List<String> scope, List<String> declared) {
        if (inScope(scope, path) || (declared != null && ScopeGlob.withinDeclared(declared, path))) {
            return;
        }
        throw new IllegalArgumentException(Words.say(
                Messages.ANCHOR_OUTSIDE_SCOPE,
                "anchor",
                Words.quoted(path),
                "scope",
                String.join(", ", declared != null ? declared : scope)));
    }

    void record(String name, boolean exists) {
        checked = true;
        found |= exists;
        if (!exists) {
            missing.add(name);
        }
    }

    /**
     * An anchor as the extraction names it: without a leading {@code ./} or a trailing {@code /}; {@code ""} for the
     * project itself, which only a path anchor may name.
     */
    static String anchorName(String anchor, boolean glob) {
        if (anchor == null || anchor.isBlank()) {
            throw new IllegalArgumentException(Words.say(Messages.ANCHOR_INVALID, "anchor", Words.quoted(anchor)));
        }
        if (anchor.startsWith("/") || List.of(anchor.split("/", -1)).contains("..")) {
            throw new IllegalArgumentException(Words.say(Messages.ANCHOR_OUTSIDE_PROJECT, "anchor", Words.quoted(anchor)));
        }
        int start = 0;
        while (anchor.startsWith("./", start)) {
            start += 2;
        }
        int end = anchor.length();
        while (end > start && anchor.charAt(end - 1) == '/') {
            end--;
        }
        String name = anchor.substring(start, end);
        if (!name.equals(".") && !name.isEmpty()) {
            return name;
        } else if (glob) {
            throw new IllegalArgumentException(Words.say(Messages.ANCHOR_INVALID, "anchor", Words.quoted(anchor)));
        } else {
            return "";
        }
    }

    /** {@code pattern} in the shared glob grammar: {@code *} within a folder, {@code **} across them, {@code ?} one character. */
    static AnchorGlob glob(String pattern) {
        return AnchorGlob.of(pattern);
    }

    /**
     * Adds to {@code extraction}, normalized, the anchors it lacks, to its {@code missingInputs}, and, when
     * the extractor checked any and the extraction doesn't report its {@code presence}, its presence.
     */
    void report(JsonObject extraction) {
        if (!missing.isEmpty()) {
            JsonValue given = extraction.get("missingInputs");
            // A missingInputs that isn't an array of strings is left as given, for Projections to report.
            boolean strings = given instanceof JsonArray array && array.stream().allMatch(name -> name instanceof JsonString);
            if (given == null || strings) {
                Set<String> names = new TreeSet<>(ByteOrder.COMPARATOR);
                names.addAll(missing);
                if (given instanceof JsonArray array) {
                    array.forEach(name -> names.add(((JsonString) name).value()));
                }
                extraction.put("missingInputs", JsonArray.ofStrings(names));
            }
        }
        if (checked && !extraction.containsKey("presence")) {
            boolean items = !extraction.array("entities").isEmpty() || !extraction.array("relationships").isEmpty();
            if (!found && items) {
                throw new IllegalStateException(
                        Words.say(Messages.SUBJECT_ABSENT_WITH_ITEMS, "missing", String.join(", ", missing)));
            }
            extraction.put("presence", JsonString.of(found ? Presence.PRESENT : Presence.ABSENT));
        }
    }
}
