<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A call's argument: its value, its name when passed by name, and whether it is spread (`...$x`). */
final readonly class Arg
{
    public function __construct(public ?string $name, public Expr $value, public bool $spread) {}
}
