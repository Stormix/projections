<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** A declaration the reader can't expand without running the application. */
final class Unresolved
{
    /** @param list<string> $conditions */
    public function __construct(
        public string $text,
        public string $reason,
        public array $conditions,
        public string $source,
        public int $line,
    ) {}
}
