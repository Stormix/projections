<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A class's property, declared on its own or promoted by its constructor. */
final class Property
{
    /**
     * @param list<string>|null $hooks the hooks it declares (`get`, `set`), when it has a hook block
     */
    public function __construct(
        public Declared $declared,
        public Modifiers $modifiers,
        public ?string $writtenType,
        public ?string $default,
        public ?array $hooks,
        public bool $promoted,
    ) {}
}
