<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Blueprint;

use GitHubNext\Projections\Laravel\Schema\Added;
use GitHubNext\Projections\Laravel\Schema\Column;
use GitHubNext\Projections\Laravel\Schema\ForeignKey;

/**
 * What a column method adds, as the modifiers chained after it change it: its columns, where they go, and the indexes
 * and foreign key they make.
 *
 * @internal
 */
final class Modified
{
    /** @var list<Column> */
    public array $columns;

    /** The last column's name, which its indexes and foreign key are over. */
    public string $name;

    /** Whether it changes columns the table has (`->change()`). */
    public bool $change = false;

    /** The column it goes after (`->after()`). */
    public ?string $after = null;

    /** Whether it goes first (`->first()`). */
    public bool $first = false;

    /** @var list<array{string, ?string}> The indexes its modifiers make: each one's kind and name, if given. */
    public array $indexes = [];

    /** The foreign key `constrained()` or `references()` makes. */
    public ?ForeignKey $key = null;

    /** @param string $tableName the table's name, which its key is named after */
    public function __construct(public readonly Added $added, public readonly string $tableName = '')
    {
        $this->columns = array_values(array_filter($added->columns, static fn (Column|string $column): bool => $column instanceof Column));
        $last = $this->columns[array_key_last($this->columns) ?? -1] ?? null;
        $this->name = $last === null ? '' : $last->name;
    }
}
