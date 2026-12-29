<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Contract;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\PhpApi\PublicApi;

/**
 * Requests for the library's tests: what the runner sends `php-public-api` for a fixture directory, on every platform.
 * A fixture holds no links, so it is its own copy with no links in it (`repository.linkFree.root`), which the SDK reads
 * where PHP can't read a checkout without following one.
 */
final class Requests
{
    private function __construct() {}

    /** The fixtures of the `php-public-api` built-in, which the library's tests read too. */
    public static function fixtures(string $path = ''): string
    {
        return dirname(__DIR__, 3) . '/php-public-api/tests/fixtures' . ($path === '' ? '' : "/{$path}");
    }

    /**
     * A scratch package holding `files` (path to source), removed when the test's process ends.
     *
     * @param array<string, string> $files
     */
    public static function package(array $files): string
    {
        $root = sys_get_temp_dir() . '/projections-php-api-' . bin2hex(random_bytes(6));
        foreach ($files as $path => $source) {
            @mkdir(dirname("{$root}/{$path}"), 0o777, true);
            file_put_contents("{$root}/{$path}", $source);
        }
        @mkdir($root, 0o777, true);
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
     * The extraction `compose` builds for `root` with `inputs`, finished as the SDK publishes it, and the request it ran
     * with, for its warnings.
     *
     * @param array<string, mixed> $inputs
     *
     * @return array{\stdClass, Request}
     */
    public static function extract(string $root, array $inputs = [], ?callable $compose = null): array
    {
        $request = self::for($root, $inputs);
        $compose ??= PublicApi::defaults(...);

        return [$request->finish(PublicApi::extract($request, $compose)), $request];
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
     * The IDs of `extraction`'s entities.
     *
     * @return list<string>
     */
    public static function ids(\stdClass $extraction): array
    {
        return array_map(static fn (object $entity): string => $entity->id, $extraction->entities);
    }

    /** The entity `id` of `extraction`. */
    public static function entity(\stdClass $extraction, string $id): object
    {
        foreach ($extraction->entities as $entity) {
            if ($entity->id === $id) {
                return $entity;
            }
        }
        throw new \AssertionError("no entity {$id}");
    }

    /** @param array<string, mixed>|object $inputs */
    public static function for(string $root, array|object $inputs = []): Request
    {
        $root = realpath($root) ?: throw new \InvalidArgumentException("No fixture directory {$root}");
        $files = self::walked($root);
        sort($files, SORT_STRING);
        $listing = tempnam(sys_get_temp_dir(), 'projections-php-api-files-');
        file_put_contents($listing, Json::encode(array_values(array_filter($files, static fn (string $file): bool => !str_starts_with($file, 'goldens/')))));
        $definition = ['id' => 'api', 'extractor' => 'php-public-api', 'inputs' => Json::asObject($inputs)];

        return Request::read(Json::encode([
            'protocolVersion' => Contract::PROTOCOL_VERSION,
            'projection' => ['id' => 'api', 'definition' => $definition],
            'repository' => [
                'mode' => 'materialized',
                'root' => $root,
                'checkout' => $root,
                'files' => ['file' => $listing],
                'linkFree' => ['root' => $root],
                'revision' => ['kind' => 'working-tree', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => true],
            ],
            'capabilities' => ['trusted' => false, 'network' => false],
        ]));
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
