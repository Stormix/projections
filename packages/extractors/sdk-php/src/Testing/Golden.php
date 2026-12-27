<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Testing;

use GitHubNext\Projections\Extractor\Json;

/** Golden files: a value checked against the JSON a test committed, or written there when asked. */
final class Golden
{
    /** The environment variable that makes `match` write golden files rather than compare with them. */
    public const string UPDATE = 'PROJECTIONS_UPDATE_GOLDEN';

    private function __construct() {}

    /**
     * Checks `value` against the golden file `file` (JSON, indented, ending in a newline), and fails, naming the file,
     * when they differ or the file is missing. With `PROJECTIONS_UPDATE_GOLDEN=1` in the environment, it writes the file
     * instead: review each difference before committing it.
     *
     * @throws \AssertionError they differ, or there is no file
     */
    public static function match(string $file, mixed $value): void
    {
        $text = Json::encode($value, JSON_PRETTY_PRINT) . "\n";
        if (getenv(self::UPDATE) === '1') {
            @mkdir(dirname($file), 0o777, true);
            if (@file_put_contents($file, $text) !== strlen($text)) {
                throw new \AssertionError("Couldn't write the golden file {$file}");
            }
            return;
        }
        $expected = @file_get_contents($file);
        if ($expected === false) {
            throw new \AssertionError("No golden file {$file}: run with " . self::UPDATE . '=1 to write it, then review it');
        }
        if ($expected !== $text) {
            throw new \AssertionError("{$file} differs from the value: if the change is intended, run with " . self::UPDATE . '=1 and review the difference');
        }
    }
}
