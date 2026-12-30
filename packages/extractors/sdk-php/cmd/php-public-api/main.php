<?php

declare(strict_types=1);

// The `php-public-api` built-in: githubnext/projections-php-api's default composition, run as an extractor. A team's
// own extractor composes its conventions on top of the same `PublicApi::defaults`.

require __DIR__ . '/../../autoload.php';
require __DIR__ . '/../../php-api/autoload.php';

use GitHubNext\Projections\PhpApi\PublicApi;

PublicApi::run(PublicApi::defaults(...));
