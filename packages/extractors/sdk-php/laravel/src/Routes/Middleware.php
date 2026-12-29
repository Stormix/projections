<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** A middleware stack or setting the application configures: the global stack, a group, an alias or another setting. */
final class Middleware
{
    /**
     * @param string $role `global`, `group`, `alias` or `setting`
     * @param list<string> $entries its middleware, or its changes (`append App\Http\Middleware\HandleInertiaRequests`),
     *     as declared
     */
    public function __construct(
        public string $role,
        public string $name,
        public array $entries,
        public string $source,
        public int $line,
    ) {}
}
