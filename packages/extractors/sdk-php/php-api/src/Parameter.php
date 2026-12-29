<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** One parameter of a function or method. */
final class Parameter
{
    /**
     * @param list<string> $attributes
     */
    public function __construct(
        public string $name,
        public int $line,
        public ?string $writtenType,
        public ?string $default,
        public bool $byReference,
        public bool $variadic,
        public array $attributes,
        /** A promoted constructor parameter's modifiers, which make it a property too. */
        public ?Modifiers $promotion,
        public Doc $doc,
    ) {}
}
