<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A class, interface, trait or enum (its `kind`), named or anonymous. */
final readonly class ClassNode
{
    public function __construct(
        public ?string $name,
        public string $kind,
        /** @var list<string> */
        public array $extends,
        /** @var list<string> */
        public array $implements,
        /** @var list<Member> */
        public array $members,
        public int $line,
    ) {}
}
