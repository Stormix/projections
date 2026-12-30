<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** A foreign key: its columns, the table it references (`on`, null when the migration doesn't say) and its columns. */
final class ForeignKey
{
    /**
     * @param list<string> $columns
     * @param list<string> $references
     */
    public function __construct(
        public string $name,
        public array $columns,
        public ?string $on,
        public array $references,
        public Origin $origin,
        public ?string $onDelete = null,
        public ?string $onUpdate = null,
    ) {}
}
