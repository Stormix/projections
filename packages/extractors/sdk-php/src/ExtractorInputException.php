<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A path of the examined revision that an extractor may not read, saying why: it leaves the repository, traverses a
 * symbolic link, has a parent that isn't a directory, can't be accessed, or isn't one of the revision's files.
 */
final class ExtractorInputException extends \RuntimeException
{
    public function __construct(
        string $message,
        /** The path the extractor gave. */
        public readonly string $path,
        ?\Throwable $previous = null,
    ) {
        parent::__construct($message, 0, $previous);
    }
}
