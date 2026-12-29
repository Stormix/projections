<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** A table's column, as Laravel's Blueprint defines it. */
final class Column
{
    /**
     * @param string $kind the Blueprint type, as Laravel's column definition names it: `string`, `bigInteger`,
     *     `decimal`, `enum`
     * @param list<string> $arguments the type's arguments, as Laravel would write them in the column's SQL: `255`,
     *     `8, 2`, `'draft', 'published'`
     * @param bool $hasDefault whether it has a default, which `default` is (`null` may be one)
     * @param mixed $default the default: a literal value, or the expression as written (`CURRENT_TIMESTAMP`,
     *     `DB::raw('now()')`)
     * @param array<string, mixed> $options modifiers that don't change the type or nullability: `comment`, `charset`,
     *     `collation`, `virtualAs`, `storedAs`, `onUpdate`, `invisible`
     */
    public function __construct(
        public string $name,
        public string $kind,
        public array $arguments,
        public Origin $origin,
        public bool $unsigned = false,
        public bool $autoIncrement = false,
        public bool $nullable = false,
        public bool $hasDefault = false,
        public mixed $default = null,
        public array $options = [],
    ) {}
}
