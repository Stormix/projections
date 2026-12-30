<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\Contract;
use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;

/**
 * Requests for the library's tests: what the runner sends `laravel-schema` for a fixture directory, on every platform.
 * A fixture holds no links, so it is its own copy with no links in it (`repository.linkFree.root`), which the SDK reads
 * where PHP can't read a checkout without following one.
 */
final class Requests
{
    private function __construct() {}

    /** The fixtures of the `laravel-schema` built-in, which the library's tests read too. */
    public static function fixtures(string $path = ''): string
    {
        return dirname(__DIR__, 3) . '/laravel-schema/tests/fixtures' . ($path === '' ? '' : "/{$path}");
    }

    /**
     * A scratch repository holding `files` (path to contents), removed when the test's process ends.
     *
     * @param array<string, string> $files
     */
    public static function repository(array $files): string
    {
        $root = sys_get_temp_dir() . '/projections-laravel-' . bin2hex(random_bytes(6));
        @mkdir($root, 0o777, true);
        foreach ($files as $path => $source) {
            @mkdir(dirname("{$root}/{$path}"), 0o777, true);
            file_put_contents("{$root}/{$path}", $source);
        }
        register_shutdown_function(static function () use ($root): void {
            $entries = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
            foreach ($entries as $entry) {
                $entry->isDir() ? rmdir($entry->getPathname()) : unlink($entry->getPathname());
            }
            rmdir($root);
        });

        return $root;
    }

    /**
     * The extraction `compose` builds for `root` with `inputs`, finished as the SDK publishes it.
     *
     * @param array<string, mixed> $inputs
     */
    public static function extract(string $root, array $inputs = [], ?callable $compose = null): \stdClass
    {
        $request = self::for($root, $inputs);

        return $request->finish(LaravelSchema::extract($request, $compose ?? LaravelSchema::defaults(...)));
    }

    /**
     * The failure `compose` fails with for `root` with `inputs`: its summary and first error, as the run's report says
     * them (`summary. First: first`).
     *
     * @param array<string, mixed> $inputs
     */
    public static function failure(string $root, array $inputs = [], ?callable $compose = null): string
    {
        try {
            self::extract($root, $inputs, $compose);
        } catch (\Throwable $error) {
            for ($failure = $error; $failure !== null && !$failure instanceof ExtractorFailedException; $failure = $failure->getPrevious()) {
            }
            if ($failure === null) {
                return get_class($error) . ': ' . $error->getMessage();
            }
            $stop = preg_match('/[.!?:]$/', $failure->summary) === 1 ? '' : '.';

            return $failure->summary . ($failure->first === null ? '' : "{$stop} First: {$failure->first}");
        }
        throw new \AssertionError('expected the extraction to fail');
    }

    /**
     * `extraction`'s entities, by ID.
     *
     * @return array<string, object>
     */
    public static function entities(\stdClass $extraction): array
    {
        $entities = [];
        foreach ($extraction->entities as $entity) {
            $entities[$entity->id] = $entity;
        }

        return $entities;
    }

    /**
     * Each statement not applied: its line and why.
     *
     * @return list<array{int, string}>
     */
    public static function unresolved(\stdClass $extraction): array
    {
        return array_map(static fn (object $item): array => [$item->line, $item->reason], $extraction->metadata->unresolved);
    }

    /**
     * What the built-in's program, or `compose` run as one, reports for `root` with `inputs`, run as an extractor
     * process runs it: its exit status, what it publishes (the extraction, or the failure report) and its log.
     *
     * @param array<string, mixed>|object $inputs
     *
     * @return array{int, \stdClass, string}
     */
    public static function run(string $root, array|object $inputs = [], ?callable $compose = null): array
    {
        $stdin = fopen('php://memory', 'w+');
        fwrite($stdin, self::json($root, $inputs));
        rewind($stdin);
        $stdout = fopen('php://memory', 'w+');
        $stderr = fopen('php://memory', 'w+');
        $status = Extractor::runWith(static fn (Request $request): array => LaravelSchema::extract($request, $compose ?? LaravelSchema::defaults(...)), $stdin, $stdout, $stderr);
        rewind($stdout);
        rewind($stderr);

        return [$status, Json::decode((string) stream_get_contents($stdout)), (string) stream_get_contents($stderr)];
    }

    /** @param array<string, mixed>|object $inputs */
    public static function for(string $root, array|object $inputs = []): Request
    {
        return Request::read(self::json($root, $inputs));
    }

    /**
     * The request the runner sends for `root` with `inputs`.
     *
     * @param array<string, mixed>|object $inputs
     */
    public static function json(string $root, array|object $inputs): string
    {
        $root = realpath($root) ?: throw new \InvalidArgumentException("No fixture directory {$root}");
        $files = self::walked($root);
        sort($files, SORT_STRING);
        $listing = tempnam(sys_get_temp_dir(), 'projections-laravel-files-');
        file_put_contents($listing, Json::encode(array_values(array_filter($files, static fn (string $file): bool => !str_starts_with($file, 'goldens/')))));
        $definition = ['id' => 'schema', 'extractor' => 'laravel-schema', 'inputs' => Json::asObject($inputs)];

        return Json::encode([
            'protocolVersion' => Contract::PROTOCOL_VERSION,
            'projection' => ['id' => 'schema', 'definition' => $definition],
            'repository' => [
                'mode' => 'materialized',
                'root' => $root,
                'checkout' => $root,
                'files' => ['file' => $listing],
                'linkFree' => ['root' => $root],
                'revision' => ['kind' => 'working-tree', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => true],
            ],
            'capabilities' => ['trusted' => false, 'network' => false],
        ]);
    }

    /**
     * The files under `directory`, relative to it and `/`-separated.
     *
     * @return list<string>
     */
    private static function walked(string $directory, string $prefix = ''): array
    {
        $files = [];
        foreach (scandir($directory) ?: [] as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            } elseif (is_dir("{$directory}/{$entry}")) {
                array_push($files, ...self::walked("{$directory}/{$entry}", "{$prefix}{$entry}/"));
            } else {
                $files[] = "{$prefix}{$entry}";
            }
        }

        return $files;
    }
}
