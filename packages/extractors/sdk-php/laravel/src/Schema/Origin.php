<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** Where something was declared: a file and a line. */
final readonly class Origin
{
    public function __construct(public string $source, public int $line) {}
}
