<?php

declare(strict_types=1);

// The PHP SDK's tests and the PHP built-ins' libraries' (each library a directory here with its own composer.json), run
// without PHPUnit, as the SDK depends on PHP alone: each `*Test.php` in a `tests` directory declares a class of the same
// name in its package's namespace and `Tests` (GitHubNext\Projections\Extractor\Tests for the SDK's) whose public `test…`
// methods are the tests. `php -n tests/run.php [filter]` runs those whose `Class::method` holds the filter; the status
// is 1 when one fails.

require __DIR__ . '/../autoload.php';
require __DIR__ . '/Assert.php';

/** Each package's tests directory, by the namespace its test classes are in. */
$suites = ['GitHubNext\\Projections\\Extractor\\Tests\\' => __DIR__];
foreach (glob(dirname(__DIR__) . '/*/composer.json') ?: [] as $manifest) {
    $library = dirname($manifest);
    $namespaces = array_keys((array) (json_decode((string) file_get_contents($manifest))->autoload->{'psr-4'} ?? []));
    if ($namespaces !== [] && is_dir("{$library}/tests")) {
        require_once "{$library}/autoload.php";
        $suites[$namespaces[0] . 'Tests\\'] = "{$library}/tests";
    }
}

$filter = $argv[1] ?? null;
$ran = 0;
$failed = [];
$files = [];
foreach ($suites as $namespace => $directory) {
    foreach (glob("{$directory}/*Test.php") ?: [] as $file) {
        $files[$file] = $namespace;
    }
}
ksort($files);
foreach ($files as $file => $namespace) {
    require_once $file;
    $class = $namespace . basename($file, '.php');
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
