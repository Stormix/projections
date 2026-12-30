<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A parameter: its name without its `$`, its type as written, and its default. */
final readonly class Param
{
    public function __construct(public string $name, public ?string $type, public ?Expr $default) {}
}
