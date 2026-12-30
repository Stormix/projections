<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/**
 * What a column method adds: its columns, and the index `morphs` adds over them.
 *
 * @internal
 */
final readonly class Added
{
    /**
     * @param list<Column|string> $columns its columns; a reason in place of one it can't tell
     * @param ?string $modelTable a foreign ID's default referenced table, for `constrained()`: the model's table for
     *     `foreignIdFor`
     * @param array{list<string>, ?string}|null $index `morphs`' index: its columns and its name, if given
     */
    public function __construct(public array $columns, public ?string $modelTable = null, public bool $foreignId = false, public ?array $index = null) {}
}
