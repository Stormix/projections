<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\ToolFailedException;
use GitHubNext\Projections\Extractor\ToolNotStartedException;
use GitHubNext\Projections\Extractor\ToolOutputTooLargeException;

/** Tools `Request::run` runs: after trust, from an argument list, with the environment granted, their output bounded. */
final class ToolsTest
{
    private static function request(bool $trusted, array $execution = []): Request
    {
        return Request::read(Json::encode([
            'protocolVersion' => 0,
            'projection' => ['id' => 'tools', 'definition' => ['id' => 'tools', 'execution' => (object) $execution]],
            'repository' => [
                'mode' => 'materialized',
                'root' => sys_get_temp_dir(),
                'revision' => ['kind' => 'commit', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => false],
            ],
            'capabilities' => ['trusted' => $trusted, 'network' => false],
        ]));
    }

    /** PHP itself, the one tool every platform the tests run on has. */
    private static function php(Request $request, string $code, string $stdin = '', ?int $maxStdout = null): string
    {
        return $request->run(PHP_BINARY, ['-n', '-r', $code], stdin: $stdin, maxStdout: $maxStdout)->stdout;
    }

    public function testATrustedRunRunsTheToolWithItsArgumentsAndStdin(): void
    {
        Assert::same('<a b>', self::php(self::request(true), 'echo "<", stream_get_contents(STDIN), ">";', 'a b'));
        Assert::throws(\RuntimeException::class, 'tools executes ecosystem tools or repository code; review it and pass --trust.', static fn () => self::php(self::request(false), 'echo 1;'));
    }

    public function testAToolHasTheBaseEnvironmentAndOnlyTheVariablesGrantedIt(): void
    {
        putenv('PROJECTIONS_TEST_GRANTED=yes');
        putenv('PROJECTIONS_TEST_WITHHELD=no');
        $code = 'echo getenv("PROJECTIONS_TEST_GRANTED"), "/", var_export(getenv("PROJECTIONS_TEST_WITHHELD"), true), "/", getenv("TZ");';
        Assert::same('yes/false/UTC', self::php(self::request(true, ['environment' => ['PROJECTIONS_TEST_GRANTED']]), $code));
    }

    public function testAFailedToolSaysHowItEndedAndTheEndOfWhatItWrote(): void
    {
        $failed = Assert::throws(ToolFailedException::class, '…', static fn () => self::request(true)->run(PHP_BINARY, ['-n', '-r', 'fwrite(STDERR, str_repeat("x\n", 40000) . "last line"); exit(3);'], purpose: "Reading\nthe schema"));
        Assert::same(3, $failed->exitCode);
        Assert::same('Reading the schema', $failed->purpose);
        Assert::same(true, str_starts_with($failed->stderr, ToolFailedException::OMITTED) && str_ends_with($failed->stderr, "x\nlast line"));
        Assert::same(true, str_starts_with($failed->getMessage(), PHP_BINARY . ' exited with exit code 3: '));
    }

    public function testAToolOverItsLimitFailsSayingWhichSettingRaisesIt(): void
    {
        $over = Assert::throws(ToolOutputTooLargeException::class, '…', static fn () => self::php(self::request(true, ['maxOutputBytes' => 10]), 'echo str_repeat("a", 11);'));
        Assert::same(11, $over->written);
        Assert::same(true, str_contains($over->getMessage(), 'set execution.maxOutputBytes to at least 11'), $over->getMessage());
        Assert::same('ab', self::php(self::request(true), 'echo "ab";', maxStdout: 2));
    }

    public function testAToolThatIsntThereDoesntStart(): void
    {
        Assert::throws(ToolNotStartedException::class, 'Could not start projections-no-such-tool', static fn () => self::request(true)->run('projections-no-such-tool'));
    }

    public function testAToolThatClosesItsOutputStillReadsAllOfItsInput(): void
    {
        $input = str_repeat('x', 1024 * 1024);
        $code = 'fclose(STDOUT); fclose(STDERR); exit(strlen(stream_get_contents(STDIN)) === 1024 * 1024 ? 0 : 5);';
        Assert::same('', self::request(true)->run(PHP_BINARY, ['-n', '-r', $code], stdin: $input)->stdout);
    }
}
