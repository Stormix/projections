<?php

declare(strict_types=1);

// Loads the library's classes without Composer, as Composer's PSR-4 autoloader does from composer.json: require this
// file, and the SDK's own autoload.php, when the library is a directory beside the extractor rather than a dependency
// Composer installed.
spl_autoload_register(static function (string $class): void {
    $namespace = 'GitHubNext\\Projections\\Laravel\\';
    if (str_starts_with($class, $namespace)) {
        $file = __DIR__ . '/src/' . str_replace('\\', '/', substr($class, strlen($namespace))) . '.php';
        if (is_file($file)) {
            require $file;
        }
    }
});
