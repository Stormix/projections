<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** One application to read: its directory (`''` or ending in `/`), its schema dump, and its migrations. */
final readonly class Application
{
    /**
     * @param ?array{string, string} $dump the schema dump's path and contents
     * @param list<array{string, string}> $migrations each migration's path and contents
     */
    public function __construct(public string $root, public ?array $dump, public array $migrations) {}
}
