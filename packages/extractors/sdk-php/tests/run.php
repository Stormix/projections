<?php

declare(strict_types=1);

// The PHP SDK's tests, run without PHPUnit, as the SDK depends on PHP alone: each `*Test.php` here declares a class of
// the same name in GitHubNext\Projections\Extractor\Tests whose public `test…` methods are the tests. `php -n
// tests/run.php [filter]` runs those whose `Class::method` holds the filter; the status is 1 when one fails.

require __DIR__ . '/../autoload.php';
require __DIR__ . '/Assert.php';

$filter = $argv[1] ?? null;
$ran = 0;
$failed = [];
$files = glob(__DIR__ . '/*Test.php') ?: [];
sort($files);
foreach ($files as $file) {
    require_once $file;
    $class = 'GitHubNext\\Projections\\Extractor\\Tests\\' . basename($file, '.php');
    foreach (get_class_methods($class) as $method) {
        $name = basename($file, '.php') . "::{$method}";
        if (!str_starts_with($method, 'test') || ($filter !== null && !str_contains($name, $filter))) {
            continue;
        }
        $ran++;
        try {
            (new $class())->{$method}();
        } catch (Throwable $error) {
            $failed[] = "{$name}: " . get_class($error) . ": {$error->getMessage()}\n  at {$error->getFile()}:{$error->getLine()}";
        }
    }
}
foreach ($failed as $failure) {
    fwrite(STDERR, "FAIL {$failure}\n");
}
echo ($ran - count($failed)) . " of {$ran} tests pass\n";
if ($ran === 0 && $filter !== null) {
    fwrite(STDERR, "No test's name holds {$filter}\n");
    exit(1);
}
exit($failed === [] ? 0 : 1);
