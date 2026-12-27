<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The examined commit read from Git's object store, with nothing on disk (`repository.mode` `git-objects`): its tree
 * listed with `git ls-tree` when opened, and its blobs read on demand through one `git cat-file --batch`, as the Rust
 * SDK reads them (`packages/extractors/sdk/src/source.rs`). Git runs as the runner runs it: no system or global
 * configuration, hooks, pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of missing
 * objects, and arguments as a list, never through a shell.
 *
 * @internal
 */
final class GitTree
{
    /** The tree entry modes of a file: regular, executable, symlink. A submodule's gitlink isn't one. */
    private const array FILE_MODES = ['100644', '100755', '120000'];

    /** A symbolic link's mode: listed, as Git lists it, but never read. */
    private const string SYMLINK = '120000';

    /** The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more). */
    private const int OBJECT_ID_DIGITS = 40;

    /** How much of a blob is read, or dropped when it's too large to read, at a time. */
    private const int SKIP_CHUNK_BYTES = 64 * 1024;

    /** The fields of an `ls-tree` record and of a `cat-file --batch` header: mode or ID, type, and blob or size. */
    private const int RECORD_FIELDS = 3;

    /** Why reading the revision fails when Git doesn't start. */
    private const string NOT_STARTED = 'Could not start git, which reading the revision needs';

    /**
     * Each file of the tree, by its repository-relative path: its mode and blob.
     *
     * @var array<string, array{string, string}>
     */
    private readonly array $entries;

    /** The running `git cat-file --batch`, started by the first read. */
    private mixed $batch = null;

    /**
     * The batch's standard input and output.
     *
     * @var array<int, resource>
     */
    private array $pipes = [];

    /**
     * The tree `tree` in the Git directory `directory`, listed now; what Git says when it fails goes to `log`, the run's
     * log (stderr when null).
     *
     * @param resource|null $log
     */
    public function __construct(private readonly string $directory, private readonly string $tree, private $log = null)
    {
        if (strlen($tree) < self::OBJECT_ID_DIGITS || preg_match('/^[0-9a-fA-F]+$/D', $tree) !== 1) {
            throw new \InvalidArgumentException('repository.git.tree must be a Git object ID');
        }
        if ($directory === '') {
            throw new \InvalidArgumentException('A git-objects request names no repository.git.directory');
        }
        $this->entries = $this->listed();
    }

    /** Ends the `git cat-file --batch`, if a read started one. */
    public function __destruct()
    {
        if ($this->batch === null) {
            return;
        }
        foreach ($this->pipes as $pipe) {
            fclose($pipe);
        }
        proc_terminate($this->batch);
        proc_close($this->batch);
        $this->batch = null;
        $this->pipes = [];
    }

    /**
     * The tree's files, repository-relative, in byte order.
     *
     * @return list<string>
     */
    public function files(): array
    {
        $names = array_map('strval', array_keys($this->entries));
        usort($names, 'strcmp');

        return $names;
    }

    /**
     * The bytes of the regular file `relative` (repository-relative), at most `maxBytes`; a symbolic link is refused,
     * as reads never follow one.
     *
     * @throws \RuntimeException it isn't a file of the tree, is a symbolic link, is too large, or can't be read
     */
    public function read(string $relative, int $maxBytes): string
    {
        $entry = $this->entries[$relative] ?? null;
        if ($entry === null) {
            throw new \RuntimeException("Cannot open extractor input {$relative}");
        }
        [$mode, $blob] = $entry;
        if ($mode === self::SYMLINK) {
            throw new \RuntimeException("Not a regular file: {$relative}");
        }
        try {
            return $this->blob($blob, $maxBytes);
        } catch (\RuntimeException $error) {
            throw new \RuntimeException("Cannot read extractor input {$relative}: {$error->getMessage()}", 0, $error);
        }
    }

    /**
     * Each file of the tree, by its repository-relative path: its mode and blob.
     *
     * @return array<string, array{string, string}>
     */
    private function listed(): array
    {
        $listing = $this->listing();
        if (preg_match('//u', $listing) !== 1) {
            throw new \RuntimeException('Git tree paths are not UTF-8');
        }
        $entries = [];
        foreach (explode("\0", $listing) as $line) {
            if ($line === '') {
                continue;
            }
            $tab = strpos($line, "\t");
            $record = $tab === false ? [] : self::fields(substr($line, 0, $tab));
            if (count($record) !== self::RECORD_FIELDS) {
                throw new \RuntimeException('Invalid Git tree entry');
            }
            [$mode, $type, $blob] = $record;
            $name = substr($line, $tab + 1);
            if ($type === 'blob' && in_array($mode, self::FILE_MODES, true) && self::writable($name)) {
                $entries[$name] = [$mode, $blob];
            }
        }

        return $entries;
    }

    /** What `git ls-tree` writes for the tree: NUL-terminated records, every file of every directory. */
    private function listing(): string
    {
        // Git's diagnostics go to a temporary file, so a long one can't fill a pipe nobody reads and stall Git.
        $stderr = tmpfile();
        if ($stderr === false) {
            throw new \RuntimeException(self::NOT_STARTED);
        }
        $descriptors = [0 => ['file', self::nullDevice(), 'r'], 1 => ['pipe', 'w'], 2 => $stderr];
        $process = $this->started(['ls-tree', '-r', '-z', '--full-tree', $this->tree], $descriptors, $pipes);
        $listing = stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        $code = proc_close($process);
        if ($code !== 0) {
            // What Git wrote is the run's log, never the failure the extractor reports.
            rewind($stderr);
            @fwrite($this->log ?? STDERR, (string) stream_get_contents($stderr));
            fclose($stderr);
            throw new \RuntimeException("git exited with exit code {$code}");
        }
        fclose($stderr);

        return (string) $listing;
    }

    /** The blob `blob`, from the `git cat-file --batch` this reader keeps running. */
    private function blob(string $blob, int $maxBytes): string
    {
        [$input, $output] = $this->batchPipes();
        fwrite($input, "{$blob}\n");
        fflush($input);
        $line = fgets($output);
        $header = $line === false ? [] : self::fields($line);
        $sized = count($header) === self::RECORD_FIELDS && preg_match('/^\d+$/D', $header[2]) === 1;
        if (!$sized || $header[0] !== $blob || $header[1] !== 'blob') {
            throw new \RuntimeException("Git object {$blob} is missing from the tree {$this->tree}");
        }
        $size = (int) $header[2];
        if ($size > $maxBytes) {
            // Consumed, so the next read stays in step.
            self::skip($output, $size + 1);
            throw new \RuntimeException("exceeds {$maxBytes} bytes");
        }
        $data = self::bytes($output, $size + 1);
        if (strlen($data) !== $size + 1 || !str_ends_with($data, "\n")) {
            throw new \RuntimeException("Truncated Git object {$blob}");
        }

        return substr($data, 0, -1);
    }

    /**
     * The `git cat-file --batch` that reads blob IDs from its standard input, started when first needed: its standard
     * input and output.
     *
     * @return array{resource, resource}
     */
    private function batchPipes(): array
    {
        if ($this->batch === null) {
            $descriptors = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['file', self::nullDevice(), 'w']];
            $this->batch = $this->started(['cat-file', '--batch'], $descriptors, $this->pipes);
        }

        return [$this->pipes[0], $this->pipes[1]];
    }

    /**
     * Git started with `arguments`, configured as the runner configures it: no system or global configuration, hooks,
     * pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of missing objects.
     *
     * @param list<string> $arguments
     * @param array<int, mixed> $descriptors
     * @param array<int, resource>|null $pipes
     *
     * @return resource
     */
    private function started(array $arguments, array $descriptors, ?array &$pipes): mixed
    {
        $command = ['git', '--git-dir', $this->directory, '--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...$arguments];
        $environment = [
            ...getenv(),
            'GIT_CONFIG_NOSYSTEM' => '1',
            'GIT_CONFIG_GLOBAL' => self::nullDevice(),
            'GIT_NO_REPLACE_OBJECTS' => '1',
            'GIT_OPTIONAL_LOCKS' => '0',
            'GIT_TERMINAL_PROMPT' => '0',
            'GIT_NO_LAZY_FETCH' => '1',
        ];
        $process = @proc_open($command, $descriptors, $pipes, null, $environment, ['bypass_shell' => true]);
        if (!is_resource($process)) {
            throw new \RuntimeException(self::NOT_STARTED);
        }

        return $process;
    }

    /** Up to `count` bytes of `stream`, fewer only when it ends first. */
    private static function bytes(mixed $stream, int $count): string
    {
        $data = '';
        while ($count > 0) {
            $chunk = fread($stream, min($count, self::SKIP_CHUNK_BYTES));
            if ($chunk === false || $chunk === '') {
                break;
            }
            $data .= $chunk;
            $count -= strlen($chunk);
        }

        return $data;
    }

    /** Reads and drops up to `count` bytes of `stream`, fewer only when it ends first. */
    private static function skip(mixed $stream, int $count): void
    {
        while ($count > 0) {
            $chunk = fread($stream, min($count, self::SKIP_CHUNK_BYTES));
            if ($chunk === false || $chunk === '') {
                return;
            }
            $count -= strlen($chunk);
        }
    }

    /**
     * The whitespace-separated fields of `text`.
     *
     * @return list<string>
     */
    private static function fields(string $text): array
    {
        return preg_split('/\s+/', trim($text), -1, PREG_SPLIT_NO_EMPTY) ?: [];
    }

    /** Whether this platform can write the file `name`: on Windows, only names it can create, as the runner lists them. */
    private static function writable(string $name): bool
    {
        return PHP_OS_FAMILY !== 'Windows' || !WindowsNames::refused($name);
    }

    /** The file Git reads as empty, and that discards what's written to it, on this platform. */
    private static function nullDevice(): string
    {
        if (PHP_OS_FAMILY === 'Windows') {
            return 'NUL';
        }

        return '/dev/null';
    }
}
