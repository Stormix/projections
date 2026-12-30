<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A namespace's function. */
final class FunctionDeclaration
{
    public function __construct(
        public Declared $declared,
        public CallableSignature $callable,
    ) {}
}
