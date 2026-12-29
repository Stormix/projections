<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\Tests\Assert;

require_once __DIR__ . '/RouteCorpus.php';

/**
 * The library writes what the Rust reader it replaced wrote over the differential corpus
 * (`packages/extractors/laravel-routes/tests/fixtures/corpus`): each case's extraction, compared byte for byte in its
 * canonical form (a truncation's by the digest of it), and the lines it writes to the run's log, exactly. Where the Rust
 * reader panicked, the read stage fails saying where the file ends.
 */
final class RoutesCorpusTest
{
    public function testEveryCaseWritesWhatTheRustReaderWrote(): void
    {
        [$results, $logs] = self::run();
        $cases = [...RouteCorpus::lines('cases.jsonl'), ...RouteCorpus::lines('truncations.jsonl')];
        Assert::same(count($cases), count($results), 'cases run');
        foreach ($cases as $number => $case) {
            $name = $case->name ?? "{$case->app}/{$case->file} cut at {$case->at} with " . json_encode($case->inputs);
            $result = $results[$number];
            if (isset($case->failure)) {
                Assert::same($case->failure, $result->failure ?? null, $name);
                continue;
            }
            $expected = isset($case->name) ? RouteCorpus::canonical(json_encode($case->rust, JSON_THROW_ON_ERROR)) : $case->extraction;
            Assert::same($expected, $result->extraction ?? $result->failure ?? null, $name);
            Assert::same($case->log, $logs[$number] ?? '', "{$name}: its log");
        }
    }

    /**
     * Runs the corpus in a process of its own (`route-corpus.php`): each case's result, and the lines it wrote to the
     * run's log.
     *
     * @return array{list<object>, list<string>}
     */
    private static function run(): array
    {
        $out = (string) tempnam(sys_get_temp_dir(), 'projections-route-corpus-out-');
        $err = (string) tempnam(sys_get_temp_dir(), 'projections-route-corpus-err-');
        try {
            $process = proc_open([PHP_BINARY, '-n', __DIR__ . '/route-corpus.php'], [1 => ['file', $out, 'w'], 2 => ['file', $err, 'w']], $pipes);
            Assert::same(true, is_resource($process), 'the corpus runner starts');
            Assert::same(0, proc_close($process), 'the corpus runner exits');
            $results = array_map(
                static fn (string $line): object => json_decode($line, false, 512, JSON_THROW_ON_ERROR),
                array_values(array_filter(explode("\n", (string) file_get_contents($out)), static fn (string $line): bool => $line !== '')),
            );
            $logs = [];
            foreach (array_slice(explode(RouteCorpus::MARK, (string) file_get_contents($err)), 1) as $part) {
                [$number, $log] = explode("\n", $part, 2);
                $logs[(int) $number] = $log;
            }

            return [$results, $logs];
        } finally {
            @unlink($out);
            @unlink($err);
        }
    }
}
