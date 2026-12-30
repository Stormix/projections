<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A class member; `MemberKind` says which parts it has. */
final readonly class Member
{
    public function __construct(
        public MemberKind $kind,
        public int $line,
        public ?FunctionNode $function = null,
        /** @var list<string> */
        public array $modifiers = [],
        public ?string $name = null,
        public ?Expr $default = null,
        public ?Expr $value = null,
        public int $start = 0,
        public int $end = 0,
    ) {}
}
