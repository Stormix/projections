<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A class, interface, trait or enum, with its members. */
final class ClassLike
{
    /**
     * @param list<string> $extends
     * @param list<string> $implements
     * @param list<string> $traits
     * @param list<Method|Property|ClassConstant|EnumCase> $members
     */
    public function __construct(
        public Declared $declared,
        public ClassKind $kind = ClassKind::Class_,
        public Modifiers $modifiers = new Modifiers(),
        /** An enum's backing type: `string` or `int`. */
        public ?string $backing = null,
        public array $extends = [],
        public array $implements = [],
        public array $traits = [],
        public array $members = [],
    ) {}
}
