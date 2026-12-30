<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** What a route runs; `Action` holds the parts each kind has. */
enum ActionKind
{
    /** A controller's `class` and `method`, or its `__invoke` when the method is null. */
    case Controller;

    case Closure;

    /** `Route::view`: the `view` it renders. */
    case View;

    /** `Route::redirect`: where `to` and with what `status`. */
    case Redirect;

    /** The health check `withRouting(health:)` adds. */
    case Health;

    /** An action the reader can't name, its `text` as written. */
    case Unknown;
}
