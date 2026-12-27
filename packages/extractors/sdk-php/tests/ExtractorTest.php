<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Json;

/** `Extractor::run` as the runner runs an extractor: a process of its own, the request on stdin. */
final class ExtractorTest
{
    /** A request for the directory `root`, a materialized revision. */
    private static function request(string $root, array $definition = []): string
    {
        return Json::encode([
            'protocolVersion' => 0,
            'projection' => ['id' => 'files', 'definition' => (object) ['id' => 'files', ...$definition]],
            'repository' => [
                'mode' => 'materialized',
                'root' => $root,
                'revision' => ['kind' => 'commit', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => false],
            ],
            'capabilities' => ['trusted' => true, 'network' => false],
        ]);
    }

    /**
     * Runs `extractor`, PHP that calls `Extractor::run`, on `request`: its status, stdout and stderr.
     *
     * @return array{int, string, string}
     */
    private static function run(string $extractor, string $request): array
    {
        $script = tempnam(sys_get_temp_dir(), 'extractor');
        $autoload = var_export(dirname(__DIR__) . '/autoload.php', true);
        file_put_contents($script, "<?php\nrequire {$autoload};\nuse GitHubNext\\Projections\\Extractor\\{Extractor, Request};\n"
            . "use GitHubNext\\Projections\\Extractor\\Schema\\{Entity, Extraction};\n{$extractor}\n");
        try {
            $process = proc_open([PHP_BINARY, '-n', '-d', 'display_errors=stdout', $script], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
            fwrite($pipes[0], $request);
            fclose($pipes[0]);
            $stdout = stream_get_contents($pipes[1]);
            $stderr = stream_get_contents($pipes[2]);

            return [proc_close($process), $stdout, $stderr];
        } finally {
            unlink($script);
        }
    }

    /** @var list<string> The revisions the tests wrote, removed once they ran. */
    private array $revisions = [];

    public function __destruct()
    {
        foreach ($this->revisions as $root) {
            $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
            foreach ($files as $file) {
                $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
            }
            rmdir($root);
        }
    }

    /** A revision on disk holding `files`, empty. */
    private function revision(array $files): string
    {
        $root = sys_get_temp_dir() . '/projections-php-' . bin2hex(random_bytes(6));
        $this->revisions[] = $root;
        foreach ($files as $file) {
            @mkdir(dirname("{$root}/{$file}"), 0o777, true);
            file_put_contents("{$root}/{$file}", '');
        }
        @mkdir($root);

        return $root;
    }

    public function testItWritesTheExtractionItsFilesMake(): void
    {
        $root = $this->revision(['composer.json', 'src/App.php']);
        [$status, $stdout, $stderr] = self::run(<<<'PHP'
            Extractor::run(function (Request $request): Extraction {
                $request->warn('Slow to read');
                $entities = array_map(fn (string $path) => new Entity(id: "file:{$path}", kind: 'file', label: $path), $request->files());

                return new Extraction(entities: array_reverse($entities));
            });
            PHP, self::request($root));
        Assert::same(0, $status, $stderr);
        Assert::json(
            '{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"file:composer.json","kind":"file","label":"composer.json"},'
                . '{"id":"file:src/App.php","kind":"file","label":"src/App.php"}],"relationships":[],"warnings":[{"message":"Slow to read"}]}',
            Json::decode($stdout),
        );
        Assert::same("warning: Slow to read\n", $stderr);
    }

    public function testPhpsOwnWarningsGoToTheLogNeverToTheExtraction(): void
    {
        [$status, $stdout, $stderr] = self::run(<<<'PHP'
            Extractor::run(function (Request $request): array {
                $missing = [];
                $missing['key'] .= 'x';

                return ['entities' => ['a' => ['kind' => 'k', 'label' => 'A']]];
            });
            PHP, self::request($this->revision([])));
        Assert::same(0, $status, $stderr);
        Assert::json('{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A"}],"relationships":[]}', Json::decode($stdout));
        Assert::same(true, str_contains($stderr, 'Undefined array key'), $stderr);
    }

    public function testAnErrorIsAFailureReportInTheSdksWordsAndWholeInTheLog(): void
    {
        [$status, $stdout, $stderr] = self::run(<<<'PHP'
            Extractor::run(function (Request $request): never {
                throw new \LogicException('Token s3cr3t rejected', 0, new \RuntimeException('the cause'));
            });
            PHP, self::request($this->revision([])));
        Assert::same(1, $status);
        Assert::json('{"protocolVersion":0,"failure":{"summary":"The extractor failed with LogicException"}}', Json::decode($stdout));
        Assert::same(true, str_contains($stderr, 'Token s3cr3t rejected') && str_contains($stderr, 'the cause'), $stderr);
    }

    public function testAnExtractionItsResultCantHoldFailsNamingTheItem(): void
    {
        [$status, $stdout, $stderr] = self::run(<<<'PHP'
            Extractor::run(fn (Request $request): array => ['entities' => [['id' => 'a', 'kind' => 'k', 'label' => 'A', 'data' => ['size' => NAN]]]]);
            PHP, self::request($this->revision([])));
        Assert::same(1, $status);
        Assert::same(true, str_contains($stderr, 'The item "a" holds a value JSON can\'t write'), $stderr);
        Assert::same('The extractor failed with InvalidArgumentException', Json::decode($stdout)->failure->summary);
    }

    public function testNoRequestOnATerminalSaysHowToRunIt(): void
    {
        if (!function_exists('posix_openpt') || PHP_OS_FAMILY === 'Windows') {
            return;
        }
        $terminal = posix_openpt(O_RDWR | O_NOCTTY);
        if ($terminal === false) {
            return;
        }
        Assert::throws(\RuntimeException::class, 'No extractor request on stdin…', static fn () => \GitHubNext\Projections\Extractor\Request::readStream($terminal));
    }

    public function testAFatalErrorIsAFailureReportWhereTheRunnerAskedForIt(): void
    {
        $root = $this->revision([]);
        $result = "{$root}/result.json";
        $request = Json::decode(self::request($root));
        $request->result = (object) ['file' => $result, 'maxBytes' => 1000];
        [$status, $stdout] = self::run(<<<'PHP'
            Extractor::run(function (Request $request): never {
                $request->warn('Slow to read');
                trigger_error('Out of patience', E_USER_ERROR);
            });
            PHP, Json::encode($request));
        Assert::same(255, $status);
        Assert::same(false, str_contains($stdout, 'protocolVersion'), $stdout);
        Assert::json('{"protocolVersion":0,"failure":{"summary":"The extractor failed"},"warnings":[{"message":"Slow to read"}]}', Json::decode(file_get_contents($result)));
    }

    public function testAnItemsEmptyDataIsTheObjectTheSchemaWantsAndMetadataIsAsGiven(): void
    {
        [$status, $stdout, $stderr] = self::run(<<<'PHP'
            Extractor::run(fn (Request $request): array => ['entities' => [['id' => 'a', 'kind' => 'k', 'label' => 'A', 'data' => []]], 'metadata' => ['data' => []]]);
            PHP, self::request($this->revision([])));
        Assert::same(0, $status, $stderr);
        Assert::same('{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A","data":{}}],"relationships":[],"metadata":{"data":[]}}', $stdout);
    }

    public function testRunWithSendsPhpsOwnWarningsToTheStderrItIsGiven(): void
    {
        $stdin = fopen('php://memory', 'w+');
        fwrite($stdin, self::request($this->revision([])));
        rewind($stdin);
        $stdout = fopen('php://memory', 'w+');
        $stderr = fopen('php://memory', 'w+');
        $status = \GitHubNext\Projections\Extractor\Extractor::runWith(function (): array {
            $missing = [];
            $missing['key'] .= 'x';

            return ['entities' => ['a' => ['kind' => 'k', 'label' => 'A']]];
        }, $stdin, $stdout, $stderr);
        rewind($stdout);
        rewind($stderr);
        $log = stream_get_contents($stderr);
        Assert::same(0, $status, $log);
        Assert::json('{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"a","kind":"k","label":"A"}],"relationships":[]}', Json::decode(stream_get_contents($stdout)));
        Assert::same(true, str_contains($log, 'Undefined array key'), $log);
    }
}
