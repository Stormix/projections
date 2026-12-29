<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

/** A name a statement gives, and the schema it qualifies it with: `public.users`, or `users` alone. */
final readonly class SqlObject
{
    public function __construct(public ?string $schema, public string $name) {}

    /**
     * Its name, when it is in the dump's default schema `default` or unqualified: another schema's table of the same
     * name is another table.
     */
    public function local(?string $default): ?string
    {
        if ($this->schema === null || ($default !== null && strcasecmp($this->schema, $default) === 0)) {
            return $this->name;
        }

        return null;
    }
}
