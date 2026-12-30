<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/** What a tool `Request::run` ran wrote, when it ran to a usable result. */
final readonly class ToolOutput
{
    public function __construct(
        /** Its stdout, as UTF-8. */
        public string $stdout,
        /** The end of its stderr: its last `Contract::MAX_STDERR` bytes, from the start of a line, after a note when it wrote more. */
        public string $stderr,
    ) {}
}
