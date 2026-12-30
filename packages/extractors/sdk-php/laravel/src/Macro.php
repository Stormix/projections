<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

/**
 * A team's macro: a method a Laravel application adds to the router or the Blueprint with `Route::macro` or
 * `Blueprint::macro`, which only running the application would define, and the PHP a call to it stands for.
 */
final readonly class Macro
{
    /** @var \Closure(MacroCall): string */
    private \Closure $expand;

    /**
     * A macro that `expand` expands. Its PHP is statements (`Route::get('/up', HealthController::class);`), read where
     * the call is, in the call's group or with the call's Blueprint as `$table`; a `CannotExpandException` it throws
     * is listed as the call's unresolved reason.
     *
     * @param callable(MacroCall): string $expand
     */
    public function __construct(callable $expand)
    {
        $this->expand = $expand(...);
    }

    /**
     * The PHP `call` expands to, as a file the reader parses.
     *
     * @throws CannotExpandException it can't expand the call, saying why
     */
    public function expand(MacroCall $call): string
    {
        return "<?php\n" . ($this->expand)($call) . "\n";
    }
}
