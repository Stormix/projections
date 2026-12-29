<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a call calls: a function's or method's `name`, a method's `receiver`, a static method's `class`, or an `expr`. */
final readonly class Callee
{
    public function __construct(
        public CalleeKind $kind,
        public ?string $name = null,
        public ?Expr $receiver = null,
        public bool $nullsafe = false,
        public ?Expr $class = null,
        public ?Expr $expr = null,
    ) {}
}
