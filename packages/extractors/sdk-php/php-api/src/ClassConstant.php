<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A class's constant. */
final class ClassConstant
{
    public function __construct(
        public Declared $declared,
        public Modifiers $modifiers,
        public ?string $writtenType,
        public string $value,
    ) {}
}
