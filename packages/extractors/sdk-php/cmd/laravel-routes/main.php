<?php

declare(strict_types=1);

// The `laravel-routes` built-in: githubnext/projections-laravel's default composition, run as an extractor. A team's
// own extractor composes its conventions on top of the same `LaravelRoutes::defaults`.

require __DIR__ . '/../../autoload.php';
require __DIR__ . '/../../laravel/autoload.php';

use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;

LaravelRoutes::run(LaravelRoutes::defaults(...));
