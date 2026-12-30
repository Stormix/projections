<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A declaration's modifiers. A member without a visibility is public. */
final class Modifiers
{
    public function __construct(
        public ?Visibility $visibility = null,
        /** Asymmetric visibility's write side: `private(set)`. */
        public ?Visibility $set = null,
        public bool $static = false,
        public bool $abstract = false,
        public bool $final = false,
        public bool $readonly = false,
    ) {}

    /** Its visibility: public when it names none. */
    public function visibility(): Visibility
    {
        return $this->visibility ?? Visibility::Public;
    }
}
