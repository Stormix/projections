<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/**
 * What every declaration has: its name, the line of its name, its doc comment's tags and its attributes, each written as
 * `#[Name(arguments)]`.
 */
final class Declared
{
    /**
     * @param list<string> $attributes
     */
    public function __construct(
        public string $name = '',
        public int $line = 0,
        public Doc $doc = new Doc(),
        public array $attributes = [],
    ) {}
}
