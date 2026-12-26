package com.githubnext.projections.extractors.jpa;

import com.githubnext.projections.extractor.Diagnostic;
import com.githubnext.projections.extractor.Extractor;
import com.githubnext.projections.extractor.Request;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Predicate;

/**
 * The Java and Kotlin sources an extraction scans: those {@code inputs.sources} selects (files, folders or globs), or
 * every {@code .java} and {@code .kt} file outside test source sets, less any {@code inputs.exclude} matches; and the
 * subject's anchors they record.
 */
final class Sources {
    /** The sources scanned without {@code inputs.sources}. */
    static final List<String> DISCOVERED = List.of("**/*.java", "**/*.kt");

    /** The summary of a selection of a file that isn't a source. */
    private static final String NOT_A_SOURCE =
            "inputs.sources names a file that isn't a Java or Kotlin source: name .java or .kt files, folders or globs";

    private Sources() {}

    private static boolean sourceFile(String path) {
        return path.endsWith(".java") || path.endsWith(".kt");
    }

    /**
     * Whether {@code path} is in a test source set ({@code src/test}, {@code src/testFixtures},
     * {@code src/integrationTest}) or a {@code test} or {@code tests} directory.
     */
    static boolean testSource(String path) {
        int slash = path.lastIndexOf('/');
        String directories = slash < 0 ? "" : path.substring(0, slash);
        for (String part : directories.split("/", -1)) {
            if (part.equals("test") || part.equals("tests") || part.equals("testFixtures") || part.endsWith("Test")) {
                return true;
            }
        }
        return false;
    }

    /** Whether discovery scans {@code path}: a source file outside test source sets. */
    static boolean discovered(String path) {
        return sourceFile(path) && !testSource(path);
    }

    private static boolean glob(String selection) {
        return selection.indexOf('*') >= 0 || selection.indexOf('?') >= 0;
    }

    /** {@code text} without each leading {@code prefix}. */
    private static String trimStart(String text, String prefix) {
        String trimmed = text;
        while (trimmed.startsWith(prefix)) {
            trimmed = trimmed.substring(prefix.length());
        }
        return trimmed;
    }

    /** {@code text} without each trailing {@code /}. */
    private static String trimEndSlashes(String text) {
        int end = text.length();
        while (end > 0 && text.charAt(end - 1) == '/') {
            end--;
        }
        return text.substring(0, end);
    }

    /** The files one selection names: a glob's matches, a folder's sources, or a file. */
    private static List<String> selected(Request request, List<String> files, String selection) {
        String trimmed = trimEndSlashes(trimStart(selection, "./"));
        List<String> chosen = new ArrayList<>();
        if (glob(trimmed)) {
            if (!Subjects.matches(request, trimmed, files)) {
                return chosen;
            }
            Glob pattern = Glob.of(trimmed);
            for (String file : files) {
                if (sourceFile(file) && pattern.matches(file)) {
                    chosen.add(file);
                }
            }
            return chosen;
        }
        // A revision without the file or folder (one before it was added) has no sources there.
        if (!Subjects.exists(request, trimmed)) {
            return chosen;
        }
        if (Subjects.isDirectory(request, trimmed)) {
            String prefix = trimmed.equals(".") ? "" : trimmed + "/";
            for (String file : files) {
                if (file.startsWith(prefix) && sourceFile(file)) {
                    chosen.add(file);
                }
            }
            return chosen;
        }
        if (!sourceFile(trimmed)) {
            throw Extractor.fail(
                    NOT_A_SOURCE,
                    Diagnostic.of("Not a .java or .kt file").at(trimmed));
        }
        chosen.add(trimmed);
        return chosen;
    }

    /**
     * The project-relative source files to scan among {@code files}, sorted: those the selections {@code sources} name,
     * or discovery finds without them (null), less those the globs {@code exclude} match. Both are checked first, as
     * {@code inputs.sources} and {@code inputs.exclude} are.
     */
    static List<String> select(Request request, List<String> files, List<String> sources, List<String> exclude) {
        Predicate<String> excluded = JpaSchemaOptions.checkExclude(exclude);
        List<String> chosen = new ArrayList<>();
        if (sources == null) {
            // The subject is then the sources that declare an entity, which the extraction anchors once they are
            // mapped.
            for (String file : files) {
                if (discovered(file)) {
                    chosen.add(file);
                }
            }
        } else {
            JpaSchemaOptions.checkSources(sources);
            for (String selection : sources) {
                chosen.addAll(selected(request, files, selection));
            }
        }
        chosen.removeIf(excluded);
        chosen.sort(Text.CODE_POINTS);
        List<String> unique = new ArrayList<>();
        for (String file : chosen) {
            if (unique.isEmpty() || !unique.get(unique.size() - 1).equals(file)) {
                unique.add(file);
            }
        }
        return unique;
    }
}
