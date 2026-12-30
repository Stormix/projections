<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A function, method, closure or arrow function. */
final class FunctionNode
{
    public function __construct(
        public ?string $name,
        /** @var list<Param> */
        public array $params,
        /** @var list<string> A closure's `use` variables, without their `$`. */
        public array $uses,
        /** @var list<Stmt> An arrow function's body is one `return` of its expression. */
        public array $body,
        public bool $arrow,
        public int $line,
    ) {}
}
