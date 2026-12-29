<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** An index or key: `primary`, `unique`, `index`, `fulltext` or `spatial` (its `kind`). */
final class Index
{
    /**
     * @param list<string> $columns
     * @param array<string, mixed> $options `algorithm`, `language` or a raw index's `expression`
     */
    public function __construct(public string $kind, public string $name, public array $columns, public array $options, public Origin $origin) {}
}
