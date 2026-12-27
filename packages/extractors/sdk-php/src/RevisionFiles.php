<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The examined revision's own files, repository-relative and `/`-separated: as the runner listed them, else as Git
 * lists a checkout's, else a materialized copy walked.
 *
 * @internal
 */
final class RevisionFiles
{
    private function __construct() {}

    /**
     * The files the runner listed in `file` (`repository.files.file`): a JSON array of paths.
     *
     * @return list<string>
     *
     * @throws \RuntimeException it can't be read, or isn't an array of paths
     */
    public static function listed(string $file): array
    {
        $text = @file_get_contents($file);
        if ($text === false) {
            throw new \RuntimeException("Cannot read the revision's file list {$file}");
        }
        try {
            $names = Json::decode($text);
        } catch (\JsonException) {
            $names = null;
        }
        if (!is_array($names) || !array_is_list($names) || array_filter($names, 'is_string') !== $names) {
            throw new \RuntimeException(Words::say(Messages::FILE_LIST_NOT_PATHS, ['file' => $file]));
        }

        return $names;
    }

    /**
     * The files and symbolic links under `directory`, relative to it, without following a linked directory.
     *
     * @return list<string>
     */
    public static function walked(string $directory, string $prefix = ''): array
    {
        $entries = @scandir($directory);
        if ($entries === false) {
            throw new \RuntimeException("Cannot list the revision's directory {$directory}");
        }
        $names = [];
        foreach ($entries as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            $path = $directory . DIRECTORY_SEPARATOR . $entry;
            if (is_link($path) || is_file($path)) {
                $names[] = $prefix . $entry;
            } elseif (is_dir($path)) {
                array_push($names, ...self::walked($path, "{$prefix}{$entry}/"));
            }
        }

        return $names;
    }

    /**
     * What Git lists in the checkout `directory`, relative to it: tracked files and untracked ones it doesn't ignore,
     * those deleted from the working tree and nested repositories left out.
     *
     * @return list<string>
     *
     * @throws \RuntimeException Git can't list them
     */
    public static function gitListed(string $directory): array
    {
        $output = Git::output(['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], $directory);
        $names = [];
        foreach (explode("\0", $output) as $name) {
            if ($name === '' || str_ends_with($name, '/')) {
                continue;
            }
            $path = $directory . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $name);
            if (is_link($path) || is_file($path)) {
                $names[] = $name;
            }
        }

        return $names;
    }
}
