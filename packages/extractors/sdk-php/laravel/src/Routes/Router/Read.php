<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Routes\Middlewares;
use GitHubNext\Projections\Laravel\Routes\Route;
use GitHubNext\Projections\Laravel\Routes\Unresolved;

/**
 * The routes, middleware and unresolved declarations read from an application.
 *
 * @internal
 */
final class Read
{
    /** @var list<Route> */
    public array $routes = [];

    /** @var list<Unresolved> */
    public array $unresolved = [];

    public Middlewares $middleware;

    /** @var list<array{string, bool}> Each route file read, and whether the application's registration reached it. */
    public array $files = [];

    public function __construct()
    {
        $this->middleware = new Middlewares();
    }
}
