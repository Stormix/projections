<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

use GitHubNext\Projections\Extractor\Schema\ResultFile;

/**
 * Publishing the extractor's one document, the extraction or a failure report
 * (.decisions/0070-extractor-result-file.md): to the file the request names in `result`, written beside it and renamed
 * to it once, so nothing else the process prints can mix with it; else to stdout, as the runner reads it from an
 * extractor that doesn't publish one.
 *
 * @internal
 */
final class Publishing
{
    /** The mode the result is written with: readable by anyone who reaches it, which the runner's private directory limits to the runner. */
    private const int MODE = 0o644;

    private function __construct() {}

    /** The request's `result`, when it names a file the SDK can publish to; else null. */
    public static function target(?Request $request): ?ResultFile
    {
        $result = $request?->message()->result;
        if ($result === null || $result->maxBytes < 1 || !self::absolute($result->file)) {
            return null;
        }

        return $result;
    }

    /**
     * Publishes `document`, whole: to `target`'s file, written to `<file>.tmp` (which must not exist), closed, then
     * renamed to it; else to `stdout`.
     *
     * @param resource $stdout
     *
     * @throws \RuntimeException it couldn't be written
     */
    public static function publish(?ResultFile $target, string $document, $stdout): void
    {
        if ($target === null) {
            self::write($stdout, $document);
            return;
        }
        $temporary = "{$target->file}.tmp";
        $handle = @fopen($temporary, 'xb');
        if ($handle === false) {
            throw new \RuntimeException("Cannot create the extractor's result {$temporary}");
        }
        try {
            // Its mode as said, whatever the umask took from it.
            @chmod($temporary, self::MODE);
            self::write($handle, $document);
        } finally {
            fclose($handle);
        }
        if (!@rename($temporary, $target->file)) {
            throw new \RuntimeException("Cannot publish the extractor's result {$target->file}");
        }
    }

    /**
     * Writes all of `text` to `stream`.
     *
     * @param resource $stream
     *
     * @throws \RuntimeException it took less
     */
    public static function write($stream, string $text): void
    {
        for ($written = 0, $length = strlen($text); $written < $length; $written += $wrote) {
            $wrote = @fwrite($stream, substr($text, $written));
            if ($wrote === false || $wrote === 0) {
                throw new \RuntimeException('The extractor could not write its output');
            }
        }
        fflush($stream);
    }

    /** Whether `path` is absolute, on this platform. */
    private static function absolute(string $path): bool
    {
        if (PHP_OS_FAMILY === 'Windows') {
            return preg_match('~^(?:[A-Za-z]:[\\\\/]|[\\\\/]{2})~', $path) === 1;
        }

        return str_starts_with($path, '/');
    }
}
