package com.githubnext.projections.extractor;

import java.io.IOException;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Paths in the examined revision: repository-relative paths that never leave the repository, files read without
 * traversing a symlink, and the file names Windows can't create. A request's {@link Request#repositoryPath},
 * {@link Request#readBytes} and {@link Request#readText} use them for its revision.
 */
public final class RepositoryPaths {
    /** The most a file read as text ({@link Request#readText}) may hold: 32 MiB. */
    public static final int MAX_READ_BYTES = 32 * 1024 * 1024;

    /** How much of a file one read takes. */
    private static final int READ_CHUNK_BYTES = 64 * 1024;

    private RepositoryPaths() {}

    /**
     * {@code relative}, a repository-relative path, as a {@code /}-separated one: {@code .} and empty segments drop, and
     * the repository's root is empty. {@code \} separates segments only on Windows; elsewhere it is a character of a
     * file's name, as Git and the file system treat it.
     *
     * @param relative the path
     * @return the normalized path
     * @throws ExtractorInputException the path is rooted, holds a NUL or has a {@code ..} segment
     */
    public static String normalize(String relative) throws ExtractorInputException {
        return String.join("/", segments(relative));
    }

    /**
     * {@code relative}, a path in the project {@code project} (repository-relative, empty for the repository's root), as
     * a repository-relative {@code /}-separated path, joined lexically: {@code .} and empty segments drop, and each
     * {@code ..} climbs one directory, out of the project if it must, but never out of the repository.
     *
     * @param project the project, repository-relative
     * @param relative the path in it
     * @return the repository-relative path
     * @throws ExtractorInputException the path is rooted, holds a NUL or climbs out of the repository
     */
    public static String join(String project, String relative) throws ExtractorInputException {
        if (leavesAtOnce(project) || leavesAtOnce(relative)) {
            throw outsideRepository(relative);
        }
        List<String> parts = new ArrayList<>();
        List<String> given = new ArrayList<>(split(project));
        given.addAll(split(relative));
        for (String part : given) {
            if (part.equals("..")) {
                if (parts.isEmpty()) {
                    throw outsideRepository(relative);
                }
                parts.remove(parts.size() - 1);
            } else if (!part.isEmpty() && !part.equals(".")) {
                parts.add(part);
            }
        }
        return String.join("/", parts);
    }

    /**
     * The file or directory {@code relative} (repository-relative) names under {@code root}, checked segment by segment:
     * every parent is a directory, none is a symlink or a junction, and the path itself exists and isn't one, unless
     * {@code allowFinalSymlink} or {@code allowMissing} allow it.
     *
     * @param root the repository's root directory
     * @param relative the repository-relative path
     * @param allowFinalSymlink whether the path itself may be a symlink (never one of its parents)
     * @param allowMissing whether the path (or a parent of it) may not exist
     * @return the path under {@code root}
     * @throws ExtractorInputException the path is refused, saying why
     */
    public static Path resolve(Path root, String relative, boolean allowFinalSymlink, boolean allowMissing)
            throws ExtractorInputException {
        List<String> segments = segments(relative);
        Path cursor = root;
        for (int index = 0; index < segments.size(); index++) {
            cursor = cursor.resolve(segments.get(index));
            boolean last = index + 1 == segments.size();
            BasicFileAttributes entry = entry(cursor, relative, allowMissing);
            if (entry == null) {
                continue;
            }
            if (NoFollow.linkLike(entry) && !(allowFinalSymlink && last)) {
                throw new ExtractorInputException("Extractor input may not traverse symlinks: " + relative, relative);
            }
            if (!last && !entry.isDirectory()) {
                throw new ExtractorInputException("Extractor input parent must be a directory: " + relative, relative);
            }
        }
        return cursor;
    }

    /**
     * Why Windows can't create {@code fileName} (a {@code /}-separated path), or null when it can: a character it
     * doesn't allow in file names, a trailing dot or space it would drop, or a reserved device name. It answers the same
     * on every platform.
     *
     * @param fileName the path
     * @return why, or null
     */
    public static String windowsReason(String fileName) {
        return WindowsNames.reason(fileName);
    }

    /**
     * The bytes of the regular file {@code relative} under {@code root}, at most {@code maxBytes}, never through a
     * symlink or junction at any component below {@code root}, even one swapped in after the path was checked
     * ({@link NoFollow}).
     */
    static byte[] readBeneath(Path root, String relative, int maxBytes) throws IOException {
        List<String> segments = segments(relative);
        if (segments.isEmpty()) {
            throw new IOException("Not a regular file: " + root);
        }
        return NoFollow.readBeneath(root, segments, root.resolve(relative), maxBytes);
    }

    /**
     * The bytes of the regular file {@code relative} in {@code copy}, the runner's copy of the revision's files with no
     * link in it ({@code repository.linkFree}), at most {@code maxBytes}: read by its path, which no link can redirect.
     * A path that leaves the copy is refused, and so, should the copy hold one after all, is a link on the way.
     */
    static byte[] readCopied(Path copy, String relative, int maxBytes) throws IOException {
        Path path = copy;
        for (String segment : segments(relative)) {
            if (!path.equals(copy) && NoFollow.linkLike(
                    Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS))) {
                throw new ExtractorInputException("Extractor input may not traverse symlinks: " + relative, relative);
            }
            path = path.resolve(segment);
        }
        Path shown = path;
        BasicFileAttributes attributes;
        try {
            attributes = Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException absent) {
            throw new IOException("Not a regular file: " + relative + " isn't in the runner's copy of the revision's files, "
                    + "which leaves out links and special files", absent);
        }
        if (!attributes.isRegularFile()) {
            throw new IOException("Not a regular file: " + shown);
        }
        try (SeekableByteChannel channel = NoFollow.bounded(
                () -> Files.newByteChannel(shown, Set.of(StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)), shown)) {
            return NoFollow.read(channel, shown, maxBytes);
        }
    }

    /** The segments of the repository-relative {@code relative}, refusing one that leaves it. */
    private static List<String> segments(String relative) throws ExtractorInputException {
        List<String> segments = new ArrayList<>();
        for (String segment : split(relative)) {
            if (!segment.isEmpty() && !segment.equals(".")) {
                segments.add(segment);
            }
        }
        if (leavesAtOnce(relative) || segments.contains("..")) {
            throw outsideRepository(relative);
        }
        requireWindowsNames(relative, segments, ToolPath.windows());
        return segments;
    }

    /**
     * Refuses, on Windows, a path with a segment Windows can't name (a {@code ?}, a trailing dot, a device name), which
     * the JDK would refuse unchecked; elsewhere such a name is a file like any other.
     */
    static void requireWindowsNames(String relative, List<String> segments, boolean windows) throws ExtractorInputException {
        String reason = windows ? WindowsNames.reason(String.join("/", segments)) : null;
        if (reason != null) {
            throw new ExtractorInputException("Extractor input " + relative + " can't name a file on Windows: " + reason, relative);
        }
    }

    /** {@code path}'s segments: split at {@code /}, and on Windows at {@code \} too. */
    private static List<String> split(String path) {
        return List.of(path.split(ToolPath.windows() ? "[/\\\\]" : "/", -1));
    }

    /** Whether {@code path} holds a NUL or starts at a root or (on Windows) a drive. */
    private static boolean leavesAtOnce(String path) {
        boolean rooted = !path.isEmpty() && (path.charAt(0) == '/' || (ToolPath.windows() && path.charAt(0) == '\\'));
        boolean drive = ToolPath.windows() && path.length() > 1 && path.charAt(1) == ':';
        return path.indexOf('\0') >= 0 || rooted || drive;
    }

    private static ExtractorInputException outsideRepository(String relative) {
        return new ExtractorInputException("Path must stay within the repository: " + relative, relative);
    }

    /** What is at {@code path}, not following a symlink, or null when nothing is and {@code allowMissing} allows that. */
    private static BasicFileAttributes entry(Path path, String relative, boolean allowMissing) throws ExtractorInputException {
        try {
            return Files.readAttributes(path, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        } catch (NoSuchFileException missing) {
            if (allowMissing) {
                return null;
            }
            throw new ExtractorInputException("Cannot access extractor input " + relative, relative, missing);
        } catch (IOException | SecurityException unreadable) {
            throw new ExtractorInputException("Cannot access extractor input " + relative, relative, unreadable);
        }
    }
}
