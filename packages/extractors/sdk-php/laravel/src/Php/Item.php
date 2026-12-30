<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** An array's item: its key, if written, its value, and whether it is spread. */
final readonly class Item
{
    public function __construct(public ?Expr $key, public Expr $value, public bool $spread) {}
}
