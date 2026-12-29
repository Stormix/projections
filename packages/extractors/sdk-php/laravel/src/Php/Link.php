<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** One call of a chain: the method's name, its arguments, and the call expression up to and including it. */
final readonly class Link
{
    /** @param list<Arg> $args */
    public function __construct(public string $name, public array $args, public Expr $expr) {}
}
