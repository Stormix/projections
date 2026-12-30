<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** What reading one application found. A stage after the read stage may change it. */
final class Application
{
    /**
     * @param string $root its directory: `''` or ending in `/`
     * @param string $registration where it registers its routes
     * @param list<Route> $routes
     * @param list<Middleware> $middleware
     * @param list<Unresolved> $unresolved
     * @param list<array{string, bool}> $files each route file read, and whether the registration reached it
     */
    public function __construct(
        public string $root,
        public string $registration,
        public array $routes,
        public array $middleware,
        public array $unresolved,
        public array $files,
    ) {}
}
