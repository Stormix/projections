<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** What a function or method takes and returns. */
final class CallableSignature
{
    /**
     * @param list<Parameter> $parameters
     */
    public function __construct(
        /** It returns by reference: `function &get()`. */
        public bool $byReference,
        public array $parameters,
        public ?string $returns,
    ) {}
}
