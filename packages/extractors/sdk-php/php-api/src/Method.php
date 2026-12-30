<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A class's method. */
final class Method
{
    public function __construct(
        public Declared $declared,
        public Modifiers $modifiers,
        public CallableSignature $callable,
    ) {}
}
