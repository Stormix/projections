<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\PhpApi\JsonReader;
use GitHubNext\Projections\PhpApi\JsonSyntaxException;

require_once __DIR__ . '/Requests.php';

/**
 * The differential corpus the Rust library's output was captured over before it was removed (its README): each
 * package, and each package of cut-off files, extracts as the Rust library extracted it, with the same warnings, and
 * each `composer.json` text reads, or fails in the same words at the same place, as serde_json read it.
 */
final class CorpusTest
{
    private static function corpus(string $path = ''): string
    {
        return Requests::fixtures('corpus' . ($path === '' ? '' : "/{$path}"));
    }

    /** A JSON value with each object's keys sorted, so it compares whatever order a writer put them in. */
    private static function sorted(mixed $value): mixed
    {
        if (!is_array($value)) {
            return $value;
        }
        $value = array_map(self::sorted(...), $value);
        if (!array_is_list($value)) {
            ksort($value, SORT_STRING);
        }

        return $value;
    }

    private static function check(string $name, string $root): void
    {
        [$extraction, $request] = Requests::extract($root);
        $golden = json_decode((string) file_get_contents(self::corpus("goldens/{$name}.json")), true, 512, JSON_THROW_ON_ERROR);
        $actual = json_decode(json_encode($extraction, JSON_THROW_ON_ERROR), true, 512, JSON_THROW_ON_ERROR);
        Assert::same(self::sorted($golden), self::sorted($actual), $name);
        $warnings = implode('', array_map(static fn (string $warning): string => "{$warning}\n", $request->warnings()));
        Assert::same((string) file_get_contents(self::corpus("goldens/{$name}.warnings")), $warnings, "{$name} warnings");
    }

    public function testEveryPackageExtractsAsTheRustLibraryDid(): void
    {
        foreach (['edge', 'sdk'] as $name) {
            self::check($name, self::corpus("packages/{$name}"));
        }
    }

    public function testEveryPackageOfCutOffFilesExtractsAsTheRustLibraryDid(): void
    {
        $packages = json_decode((string) file_get_contents(self::corpus('cuts.json')), true, 512, JSON_THROW_ON_ERROR);
        foreach ($packages as $n => $cuts) {
            $files = ['composer.json' => "{\"name\": \"corpus/cut{$n}\", \"autoload\": {\"classmap\": [\"src/\"]}}\n"];
            foreach ($cuts as $i => [$source, $offset]) {
                $files["src/f{$i}.php"] = substr((string) file_get_contents(self::corpus("packages/{$source}")), 0, $offset);
            }
            self::check("cut{$n}", Requests::package($files));
        }
    }

    public function testEveryManifestReadsOrFailsAsSerdeJsonDid(): void
    {
        $texts = json_decode((string) file_get_contents(self::corpus('manifests.json')), true, 512, JSON_THROW_ON_ERROR);
        $goldens = json_decode((string) file_get_contents(self::corpus('goldens/manifests.json')), true, 512, JSON_THROW_ON_ERROR);
        Assert::same(count($goldens), count($texts));
        foreach ($texts as $i => $text) {
            $text = str_starts_with($text, "\u{FEFF}") ? substr($text, strlen("\u{FEFF}")) : $text;
            try {
                $read = JsonReader::read($text) instanceof \stdClass ? 'object' : 'not object';
            } catch (JsonSyntaxException $error) {
                $read = "{$error->jsonLine}|{$error->getMessage()}";
            }
            Assert::same($goldens[$i], $read, "manifest {$i}");
        }
    }
}
