<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Paths in the examined revision (the paths-and-processes tier, docs/contracts/extractors.md#conformance):
 * repository-relative paths that never leave the repository, and files read without following a symbolic link. PHP
 * can't open a file relative to a held directory, so a read checks each component without following it, opens the
 * file by its path, and reads it only when Linux says the file it opened is at that path: a component swapped for a
 * link in between leads to a file at another path, and the read is refused. Other platforms can't say, so there a read
 * is refused (the SDK's README), unless the runner gave a copy with no links in it (`repository.linkFree.root`, decision
 * 0072), which is read by path on every platform.
 *
 * @internal
 */
final class RepositoryPaths
{
    /** How much of a file one read takes. */
    private const int READ_CHUNK_BYTES = 64 * 1024;

    private function __construct() {}

    /** Whether this is Windows, where `\` separates a path's segments too and a `:` names a drive or a stream. */
    private static function windows(): bool
    {
        return PHP_OS_FAMILY === 'Windows';
    }

    /** @return list<string> */
    private static function split(string $path): array
    {
        return preg_split(self::windows() ? '~[/\\\\]~' : '~/~', $path) ?: [$path];
    }

    /** Whether `path` holds a NUL or starts at a root, or on Windows holds a `:` anywhere. */
    private static function leavesAtOnce(string $path): bool
    {
        return str_contains($path, "\0") || str_starts_with($path, '/') || (self::windows() && (str_starts_with($path, '\\') || str_contains($path, ':')));
    }

    private static function outside(string $relative): ExtractorInputException
    {
        return new ExtractorInputException("Path must stay within the repository: {$relative}", $relative);
    }

    /**
     * The segments of the repository-relative `relative`, without `.` and empty ones.
     *
     * @return list<string>
     *
     * @throws ExtractorInputException it leaves the repository
     */
    public static function segments(string $relative): array
    {
        $segments = array_values(array_filter(self::split($relative), static fn (string $segment): bool => $segment !== '' && $segment !== '.'));
        if (self::leavesAtOnce($relative) || in_array('..', $segments, true)) {
            throw self::outside($relative);
        }

        return $segments;
    }

    /**
     * `relative`, a path in the project `project` (repository-relative, `''` for the root), as a repository-relative
     * `/`-separated path, joined lexically: each `..` climbs one directory, out of the project if it must, but never out
     * of the repository.
     *
     * @throws ExtractorInputException it leaves the repository
     */
    public static function join(string $project, string $relative): string
    {
        if (self::leavesAtOnce($project) || self::leavesAtOnce($relative)) {
            throw self::outside($relative);
        }
        $parts = [];
        foreach ([...self::split($project), ...self::split($relative)] as $part) {
            if ($part === '' || $part === '.') {
                continue;
            } elseif ($part === '..') {
                if ($parts === []) {
                    throw self::outside($relative);
                }
                array_pop($parts);
            } else {
                $parts[] = $part;
            }
        }

        return implode('/', $parts);
    }

    /**
     * The file or directory `relative` (repository-relative) names under `root`, checked segment by segment: every
     * parent is a directory, none is a symbolic link (on Windows a junction too), and the path itself exists and isn't
     * one, unless `allowMissing`. An error's path is `given`, the path as the extractor gave it.
     *
     * @throws ExtractorInputException it is refused, saying why
     */
    public static function resolve(string $root, string $relative, bool $allowMissing, string $given): string
    {
        $segments = self::segments($relative);
        if ($segments === []) {
            if (!is_dir($root) && !$allowMissing) {
                throw new ExtractorInputException("Cannot access extractor input {$relative}", $given);
            }
            return $root;
        }
        $cursor = $root;
        $final = self::windows() ? @readlink($root) : false;
        foreach ($segments as $index => $segment) {
            $cursor .= DIRECTORY_SEPARATOR . $segment;
            $entry = @lstat($cursor);
            if ($entry === false) {
                if ($allowMissing) {
                    return $root . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $segments);
                }
                throw new ExtractorInputException("Cannot access extractor input {$relative}", $given);
            }
            $last = $index === count($segments) - 1;
            $parent = $final;
            $final = self::windows() ? @readlink($cursor) : false;
            if (self::isLink($cursor, $entry) || (self::windows() && !self::finalBeneath($final, $parent, $segment))) {
                throw new ExtractorInputException("Extractor input may not traverse symlinks: {$relative}", $given);
            } elseif (!$last && ($entry['mode'] & 0o170000) !== 0o040000) {
                throw new ExtractorInputException("Extractor input parent must be a directory: {$relative}", $given);
            }
        }

        return $cursor;
    }

    /** Whether `path`, which `lstat` saw as `entry`, is a symbolic link. */
    private static function isLink(string $path, array $entry): bool
    {
        return ($entry['mode'] & 0o170000) === 0o120000 || is_link($path);
    }

    /**
     * On Windows, whether `final`, the final path PHP's `readlink` gives for an entry (a link's target, any other
     * entry's own path), is the entry `segment` within the directory whose final path is `parent`: a junction, which
     * `lstat` doesn't mark as a link, leads elsewhere. Windows compares names without case.
     */
    private static function finalBeneath(string|false $final, string|false $parent, string $segment): bool
    {
        return $final !== false && $parent !== false && strcasecmp($final, rtrim($parent, '\\/') . '\\' . $segment) === 0;
    }

    /** The directory whose links name what each of this process's descriptors opened: Linux's. */
    private const string DESCRIPTORS = '/proc/self/fd';

    /**
     * The bytes of the regular file `relative` (repository-relative) under `root`, at most `maxBytes`, never through a
     * link at any component below `root`, even one swapped in after the path was checked: the file is opened by its
     * path and read only when the kernel says the file it opened is at that path, through no link. Only Linux says so
     * to PHP (`/proc/self/fd`), so elsewhere a read is refused: there, declare the system in `extractor.linkFree`, and the
     * runner gives a copy with no links in it, which `readCopied` reads.
     *
     * @throws ExtractorInputException a component is a link, or isn't a directory, or this platform can't tell
     * @throws \RuntimeException it can't be read, isn't a regular file, or holds more
     */
    public static function readBeneath(string $root, string $relative, int $maxBytes, string $given): string
    {
        $path = self::resolve($root, $relative, false, $given);
        $checked = @lstat($path);
        if ($checked !== false && ($checked['mode'] & 0o170000) !== 0o100000) {
            throw new \RuntimeException("Not a regular file: {$relative}");
        }
        if (PHP_OS_FAMILY !== 'Linux' || !is_dir(self::DESCRIPTORS)) {
            throw new ExtractorInputException(
                "PHP on " . PHP_OS_FAMILY . " can't tell a file it opened from one a link led to, so the SDK doesn't read "
                    . "{$relative} from disk there: declare this system in the definition's extractor.linkFree, so the "
                    . "runner gives the extractor a copy with no links in it, or run the extractor on Linux",
                $given,
            );
        }
        $base = realpath($root);
        $expected = $base === false ? false : $base . '/' . implode('/', self::segments($relative));
        $handle = $expected === false || $checked === false ? false : self::open($expected);
        if ($handle === false) {
            throw new \RuntimeException("Cannot open {$relative}");
        }
        try {
            $opened = fstat($handle);
            if ($opened === false || ($opened['mode'] & 0o170000) !== 0o100000) {
                throw new \RuntimeException("Not a regular file: {$relative}");
            }
            // A component swapped for a link after it was checked leads to another file, or to one at another path.
            if (!self::opens($handle, $expected, $checked)) {
                throw new ExtractorInputException("Extractor input may not traverse symlinks: {$relative}", $given);
            }

            return self::readOpened($handle, $opened, $relative, $maxBytes);
        } finally {
            fclose($handle);
        }
    }

    /**
     * The bytes of the regular file `relative` (repository-relative) in `copy`, the runner's copy of the revision's files
     * with no link in it (`repository.linkFree.root`), at most `maxBytes`: read by its path, which no link can redirect,
     * on every platform. A path that leaves the copy is refused, and so, should the copy hold one after all, is a link on
     * the way. A file the copy left out (a link or a special file) reads as absent.
     *
     * @throws ExtractorInputException it leaves the repository, or passes a link
     * @throws \RuntimeException it isn't in the copy, isn't a regular file, or holds more than `maxBytes`
     */
    public static function readCopied(string $copy, string $relative, int $maxBytes, string $given): string
    {
        $segments = self::segments($relative);
        $path = $copy;
        // On Windows a junction reads as a directory: each component must also resolve beneath the one before it.
        $final = self::windows() ? @readlink($copy) : false;
        foreach ($segments as $index => $segment) {
            $path .= DIRECTORY_SEPARATOR . $segment;
            $entry = @lstat($path);
            $parent = $final;
            $final = self::windows() ? @readlink($path) : false;
            if ($entry === false) {
                throw new \RuntimeException(
                    "Not a regular file: {$relative} isn't in the runner's copy of the revision's files, which leaves out links and special files",
                );
            } elseif (self::isLink($path, $entry) || (self::windows() && !self::finalBeneath($final, $parent, $segment))) {
                throw new ExtractorInputException("Extractor input may not traverse symlinks: {$relative}", $given);
            } elseif ($index < count($segments) - 1 && ($entry['mode'] & 0o170000) !== 0o040000) {
                throw new ExtractorInputException("Extractor input parent must be a directory: {$relative}", $given);
            }
        }
        $handle = $segments === [] ? false : self::open($path);
        if ($handle === false) {
            throw new \RuntimeException("Cannot open {$relative}");
        }
        try {
            $opened = fstat($handle);
            if ($opened === false || ($opened['mode'] & 0o170000) !== 0o100000) {
                throw new \RuntimeException("Not a regular file: {$relative}");
            }

            return self::readOpened($handle, $opened, $relative, $maxBytes);
        } finally {
            fclose($handle);
        }
    }

    /**
     * The bytes of `handle`, the regular file `relative` (repository-relative) that `fstat` found as `opened`, read to its
     * end: at most `maxBytes`, a chunk past the bound at most, since the file may grow while it is read. Its errors name
     * the file as the repository does, never where it was read (a runner's copy is in a private directory of its own),
     * in the words a read from Git objects uses.
     *
     * @param resource $handle
     * @param array<int|string, int> $opened
     *
     * @throws \RuntimeException it can't be read, or holds more than `maxBytes`
     */
    private static function readOpened($handle, array $opened, string $relative, int $maxBytes): string
    {
        if ($opened['size'] > $maxBytes) {
            throw new \RuntimeException("Cannot read extractor input {$relative}: exceeds {$maxBytes} bytes");
        }
        $data = '';
        while (!feof($handle)) {
            $chunk = fread($handle, self::READ_CHUNK_BYTES);
            if ($chunk === false) {
                throw new \RuntimeException("Cannot read extractor input {$relative}");
            }
            $data .= $chunk;
            if (strlen($data) > $maxBytes) {
                throw new \RuntimeException("Cannot read extractor input {$relative}: exceeded {$maxBytes} bytes while reading");
            }
        }

        return $data;
    }

    /**
     * `path` opened to read without waiting: a FIFO swapped in after it was checked mustn't block the read before `fstat`
     * refuses it. PHP's `n` mode is `O_NONBLOCK`, which changes nothing for a regular file.
     *
     * @return resource|false
     */
    public static function open(string $path)
    {
        return @fopen($path, 'rbn');
    }

    /**
     * Whether `handle`, an open file, is the file at `expected`, an absolute path without a link in it, that `checked`
     * (its `lstat` before it was opened) found: the same file (device and inode), still linked, and, as Linux says, every
     * descriptor of this process holding it names `expected` as where it was opened. A file reached through a link is
     * named by where it really is; one unlinked since is named with ` (deleted)` after it, which could be `expected`,
     * so a file without a link left is refused.
     *
     * @param resource $handle
     * @param array<int|string, int> $checked
     */
    public static function opens($handle, string $expected, array $checked): bool
    {
        $opened = fstat($handle);
        if ($opened === false || $opened['dev'] !== $checked['dev'] || $opened['ino'] !== $checked['ino'] || $opened['nlink'] < 1) {
            return false;
        }
        // PHP can't say which descriptor is `handle`'s, so every descriptor holding the file must name `expected`:
        // `handle`'s is among them, and another, opened before and since unlinked, mustn't vouch for it.
        $named = 0;
        foreach (@scandir(self::DESCRIPTORS) ?: [] as $descriptor) {
            $link = self::DESCRIPTORS . "/{$descriptor}";
            $held = preg_match('/^\\d+$/', $descriptor) === 1 ? @stat($link) : false;
            if ($held === false || $held['dev'] !== $opened['dev'] || $held['ino'] !== $opened['ino']) {
                continue;
            } elseif (@readlink($link) !== $expected) {
                return false;
            } else {
                $named++;
            }
        }

        return $named > 0;
    }
}
