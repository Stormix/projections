<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a call calls. */
enum CalleeKind
{
    /** `name(...)`. */
    case Function;

    /** `$receiver->name(...)` or `?->`. */
    case Method;

    /** `Class::name(...)`. */
    case Static;

    /** `$callable(...)` and the like. */
    case Dynamic;
}
