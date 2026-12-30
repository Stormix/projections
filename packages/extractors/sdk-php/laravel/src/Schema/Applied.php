<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/**
 * One application's schema after its dump and migrations: what the apply stage makes of an `Application`, with the
 * application it is, so a stage that filters or reorders `Schema::$states` keeps each with its own.
 */
final class Applied
{
    /**
     * @param string $root the application's directory (`''` or ending in `/`), which its tables' IDs and metadata are
     *     under
     * @param ?string $dump the path of the schema dump it started from
     * @param State $state its tables, and what wasn't applied
     * @param list<array{migration: string, source: string, applied: bool}> $migrations the migrations read, each with
     *     whether it was applied: one the dump already holds isn't
     */
    public function __construct(public readonly string $root, public readonly ?string $dump, public State $state, public array $migrations) {}
}
