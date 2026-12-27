<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/** A tool that didn't start: it doesn't exist, isn't executable, or its working directory is missing. */
final class ToolNotStartedException extends ToolException
{
    public function __construct(string $tool, ?string $purpose = null, ?\Throwable $previous = null)
    {
        parent::__construct("Could not start {$tool}", $tool, "Could not start {$tool}", $purpose, $previous);
    }
}
