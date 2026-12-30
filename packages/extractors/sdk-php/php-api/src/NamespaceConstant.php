<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A namespace's `const NAME = value;`. */
final class NamespaceConstant
{
    public function __construct(
        public Declared $declared,
        public string $value,
    ) {}
}
