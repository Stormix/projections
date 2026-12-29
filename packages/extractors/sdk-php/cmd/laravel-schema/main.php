<?php

declare(strict_types=1);

// The `laravel-schema` built-in: githubnext/projections-laravel's default composition, run as an extractor. A team's
// own extractor composes its conventions on top of the same `LaravelSchema::defaults`.

require __DIR__ . '/../../autoload.php';
require __DIR__ . '/../../laravel/autoload.php';

use GitHubNext\Projections\Laravel\Schema\LaravelSchema;

LaravelSchema::run(LaravelSchema::defaults(...));
