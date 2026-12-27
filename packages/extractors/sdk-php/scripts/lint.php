<?php

declare(strict_types=1);

// The PHP SDK's lint (tools check's `php` gate): every PHP file it has, checked by `php -l` on the PHP running this,
// which CI runs on the floor the SDK supports. Each problem is written `file:line: message`, and the status is 1 when
// there is one.

$root = dirname(__DIR__);
// Problems name files from the repository's root, as the gate that runs this reads them.
$repository = dirname($root, 3);
$problems = 0;
$files = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root, FilesystemIterator::SKIP_DOTS));
$paths = [];
foreach ($files as $file) {
    if ($file->isFile() && $file->getExtension() === 'php' && !str_contains($file->getPathname(), DIRECTORY_SEPARATOR . 'vendor' . DIRECTORY_SEPARATOR)) {
        $paths[] = $file->getPathname();
    }
}
sort($paths);
foreach ($paths as $path) {
    $process = proc_open([PHP_BINARY, '-n', '-l', $path], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $said = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    if (proc_close($process) !== 0) {
        $problems++;
        $relative = str_replace(DIRECTORY_SEPARATOR, '/', substr($path, strlen($repository) + 1));
        $line = preg_match('/ on line (\d+)/', $said, $match) === 1 ? $match[1] : '1';
        $message = trim(preg_replace('/^(PHP )?(Parse|Fatal) error:\s*| in \S+ on line \d+|Errors parsing \S+/m', '', $said));
        fwrite(STDERR, "{$relative}:{$line}: {$message}\n");
    }
}
echo count($paths) . ' PHP files checked, ' . $problems . " with problems\n";
exit($problems === 0 ? 0 : 1);
