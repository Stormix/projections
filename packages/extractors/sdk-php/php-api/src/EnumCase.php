<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** An enum's case, with its value when it is backed. */
final class EnumCase
{
    public function __construct(
        public Declared $declared,
        public ?string $value,
    ) {}
}
