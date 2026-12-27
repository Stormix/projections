<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Git as the SDK runs it to list a revision: from an argument list, through the SDK's tool runner, with this process's
 * environment.
 *
 * @internal
 */
final class Git
{
    private function __construct() {}

    /**
     * What `git` writes to stdout for `arguments`, run in `directory`.
     *
     * @param list<string> $arguments
     *
     * @throws \RuntimeException it didn't start, or failed
     */
    public static function output(array $arguments, string $directory): string
    {
        try {
            return ToolRunner::run('git', $arguments, $directory, '', getenv(), Contract::MAX_STDOUT, null)->stdout;
        } catch (ToolException $failed) {
            throw new \RuntimeException("Git couldn't list the revision's files in {$directory}: {$failed->getMessage()}", 0, $failed);
        }
    }
}
