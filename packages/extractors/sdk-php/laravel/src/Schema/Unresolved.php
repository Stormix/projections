<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** A statement the reader didn't apply, with why: it may change the schema in a way a static reading can't follow. */
final readonly class Unresolved
{
    public function __construct(public string $text, public string $reason, public Origin $origin) {}
}
