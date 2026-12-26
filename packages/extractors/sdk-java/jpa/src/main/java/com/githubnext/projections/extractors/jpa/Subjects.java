package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.ExtractorInputException;
import com.githubnext.projections.extractor.Request;
import com.githubnext.projections.extractor.json.JsonArray;
import com.githubnext.projections.extractor.json.JsonObject;
import com.githubnext.projections.extractor.json.JsonString;
import com.githubnext.projections.extractor.schema.Presence;
import java.util.ArrayList;
import java.util.List;

/**
 * The subject's anchors, as the Rust SDK's context checks them, on the Java SDK's {@link Request#subjectExists} and
 * {@link Request#subjectMatches}: a glob matched against a list of files the extractor gives, a folder of the revision,
 * and alternative globs the subject is discovered with.
 */
final class Subjects {
    private Subjects() {}

    /**
     * Whether the glob anchor {@code pattern} matches one of {@code files}, recorded as the request records it (against
     * the project's files, of which {@code files} are the files stage's).
     */
    static boolean matches(Request request, String pattern, List<String> files) {
        request.subjectMatches(pattern);
        Glob glob = Glob.of(pattern);
        return files.stream().anyMatch(file -> glob.matches(file));
    }

    /** Whether the path anchor {@code path} exists, recorded; {@code ""} is the project itself. */
    static boolean exists(Request request, String path) {
        return request.subjectExists(path.isEmpty() ? "." : path);
    }

    /**
     * Whether {@code path}, relative to the project, is a folder of the revision: the project, or one holding files.
     */
    static boolean isDirectory(Request request, String path) {
        String normalized;
        try {
            normalized = request.repositoryPath(path);
        } catch (ExtractorInputException refused) {
            throw new IllegalArgumentException(refused.getMessage(), refused);
        }
        if (normalized.isEmpty()) {
            return true;
        }
        String project = request.project().isEmpty() ? "" : request.project() + "/";
        String prefix = normalized + "/";
        return request.files().stream().anyMatch(file -> (project + file).startsWith(prefix));
    }

    /**
     * Records the alternative globs {@code patterns} a subject is discovered with against {@code files}, the subject's
     * files, as the Rust SDK's {@code subject_matches_any} does: those that match are its anchors, so an alternative
     * the
     * revision doesn't use isn't missing; when none matches, every one is, and the subject is absent. The request
     * matches anchors against every file of the project, not {@code files}, so the missing ones are written into
     * {@code extraction} ({@code missingInputs}, and {@code presence} absent) rather than recorded.
     *
     * @return whether any matches
     */
    static boolean matchesAny(Request request, List<String> patterns, List<String> files, JsonObject extraction) {
        List<String> anchors = new ArrayList<>();
        for (String pattern : patterns) {
            anchors.add(trimmed(pattern));
        }
        List<String> matching = new ArrayList<>();
        for (String pattern : anchors) {
            Glob glob = Glob.of(pattern);
            if (files.stream().anyMatch(file -> glob.matches(file))) {
                matching.add(pattern);
            }
        }
        if (!matching.isEmpty()) {
            matching.forEach(request::subjectMatches);
            return true;
        }
        anchors.sort(Text.CODE_POINTS);
        extraction.put("missingInputs", JsonArray.ofStrings(anchors));
        extraction.put("presence", JsonString.of(Presence.ABSENT));
        return false;
    }

    /** An anchor without a leading {@code ./} or a trailing {@code /}, as the SDKs normalize one. */
    private static String trimmed(String anchor) {
        String name = anchor;
        while (name.startsWith("./")) {
            name = name.substring(2);
        }
        int end = name.length();
        while (end > 0 && name.charAt(end - 1) == '/') {
            end--;
        }
        return name.substring(0, end);
    }
}
