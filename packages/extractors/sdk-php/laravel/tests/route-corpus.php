<?php

declare(strict_types=1);

// Runs the `laravel-routes` corpus (RouteCorpus) as `RoutesCorpusTest` reads it, in a process of its own so each case's
// lines in the run's log can be told apart: before each case it writes `RouteCorpus::MARK` and the case's number to
// stderr, and after it one line of JSON to stdout, the case's canonical extraction (a truncation's digest of it) or its
// failure. `php -n route-corpus.php`.

require __DIR__ . '/../../autoload.php';
require __DIR__ . '/../autoload.php';
require __DIR__ . '/RouteCorpus.php';

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Laravel\Tests\RouteCorpus;
use GitHubNext\Projections\Laravel\Tests\RouteRequests;

/** What `inputs` make of the application at `root`: its canonical extraction, or its failure. */
$run = static function (string $root, object $inputs): array {
    try {
        return ['extraction' => RouteCorpus::canonical(Json::encode(RouteRequests::extract($root, get_object_vars($inputs))))];
    } catch (\Throwable) {
        return ['failure' => RouteRequests::failure($root, get_object_vars($inputs))];
    }
};

$applications = RouteCorpus::applications();
$number = 0;
foreach (RouteCorpus::lines('cases.jsonl') as $case) {
    fwrite(STDERR, RouteCorpus::MARK . $number++ . "\n");
    echo json_encode($run($applications[$case->app], $case->inputs), JSON_THROW_ON_ERROR), "\n";
}
// Each truncation reads its application with the one file cut short.
foreach (RouteCorpus::lines('truncations.jsonl') as $case) {
    $file = "{$applications[$case->app]}/{$case->file}";
    $whole = (string) file_get_contents($file);
    file_put_contents($file, substr($whole, 0, $case->at));
    fwrite(STDERR, RouteCorpus::MARK . $number++ . "\n");
    $result = $run($applications[$case->app], $case->inputs);
    if (isset($result['extraction'])) {
        $result['extraction'] = RouteCorpus::digest($result['extraction']);
    }
    echo json_encode($result, JSON_THROW_ON_ERROR), "\n";
    file_put_contents($file, $whole);
}
