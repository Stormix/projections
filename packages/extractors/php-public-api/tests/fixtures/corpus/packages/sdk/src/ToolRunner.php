<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The SDK's tool runner: a program run from an argument list, never through a shell
 * (.decisions/0033-no-shell-string-parsing.md), with exactly the environment it's given, its stdout bounded and the end
 * of its stderr kept, as every SDK runs a tool. A failed run is a `ToolException`, which a failure's summary says in the
 * SDK's words, led by the run's purpose. The runner supervises the extractor's whole process tree and bounds it by the
 * definition's `execution.timeoutMs`; a tool stays in that tree, so the runner's timeout stops it with the extractor.
 *
 * @internal
 */
final class ToolRunner
{
    /** How much of a pipe one read takes. */
    private const int CHUNK_BYTES = 8 * 1024;

    /** How long one wait for a pipe to be ready lasts, in microseconds, before the tool is asked whether it ended. */
    private const int WAIT_MICROSECONDS = 200_000;

    /** How long to wait between asking whether a tool whose pipes closed has ended, in microseconds. */
    private const int POLL_MICROSECONDS = 1_000;

    /** The signal that stops a tool at once. */
    private const int SIGKILL = 9;

    /** The characters cmd.exe reads as syntax in a batch file's arguments. */
    private const string BATCH_SYNTAX = "\"%&|<>^!\r\n";

    private function __construct() {}

    /**
     * Runs `tool` with `arguments` in `directory` with exactly `environment`, writing `stdin` to it, and waits for it.
     * Its stdout is bounded to `limit` bytes (at most `Contract::MAX_STDOUT`): a tool that writes more fails, saying how
     * much it wrote, counted up to `Contract::MAX_STDOUT`. Only the end of its stderr is kept. `extractionLimit` is the
     * extraction's limit when `limit` is the run's own, lower `maxStdout`.
     *
     * @param list<string> $arguments
     * @param array<string, string> $environment
     *
     * @throws ToolException it didn't start, failed, wrote too much, or wrote stdout that isn't UTF-8
     */
    public static function run(
        string $tool,
        array $arguments,
        string $directory,
        string $stdin,
        array $environment,
        int $limit,
        ?string $purpose,
        ?int $extractionLimit = null,
    ): ToolOutput {
        foreach ([$tool, ...$arguments] as $part) {
            if (!is_string($part) || str_contains($part, "\0")) {
                throw new \InvalidArgumentException('A tool is run from a list of strings without NULs');
            }
        }
        if ($tool === '') {
            throw new \InvalidArgumentException('A tool is run from a nonempty program');
        }
        $windows = PHP_OS_FAMILY === 'Windows';
        if ($windows) {
            self::checkBatchArguments($tool, $arguments);
        }
        $limit = min(max($limit, 0), Contract::MAX_STDOUT);
        if (!is_dir($directory) || ($windows ? false : !self::found($tool, $directory, $environment['PATH'] ?? ''))) {
            throw new ToolNotStartedException($tool, $purpose);
        }
        // Windows selects on sockets alone, so the tool's output reaches the SDK through socket pairs there.
        $output = $windows ? ['socket'] : ['pipe', 'w'];
        $descriptors = [0 => $windows ? ['socket'] : ['pipe', 'r'], 1 => $output, 2 => $output];
        $process = @proc_open([$tool, ...$arguments], $descriptors, $pipes, $directory, $environment, ['bypass_shell' => true]);
        if (!is_resource($process)) {
            throw new ToolNotStartedException($tool, $purpose);
        }
        [$stdout, $written, $stderr, $status] = self::communicate($process, $pipes, $stdin, $limit);
        $stderr = ToolFailedException::tail($stderr, Contract::MAX_STDERR);
        if ($written > $limit) {
            throw new ToolOutputTooLargeException($tool, $limit, $written <= Contract::MAX_STDOUT ? $written : null, $purpose, $extractionLimit);
        }
        if ($status['signaled']) {
            throw new ToolFailedException($tool, null, $status['termsig'], Text::wellFormed($stdout), $stderr, $purpose);
        }
        if ($status['exitcode'] !== 0) {
            throw new ToolFailedException($tool, $status['exitcode'], null, Text::wellFormed($stdout), $stderr, $purpose);
        }
        if (preg_match('//u', $stdout) !== 1) {
            $words = 'Extractor tool stdout is not UTF-8';
            throw new ToolException($words, $tool, $words, $purpose);
        }

        return new ToolOutput($stdout, $stderr);
    }

    /**
     * Writes `stdin` to the tool and reads what it writes until it closes its output, then waits for it to end: its
     * stdout kept up to `limit` bytes, how much it wrote (counted up to past `Contract::MAX_STDOUT`, where it is
     * stopped), the end of its stderr, and how it ended.
     *
     * @param resource $process
     * @param array<int, resource> $pipes
     *
     * @return array{string, int, string, array{signaled: bool, termsig: int, exitcode: int}}
     */
    private static function communicate($process, array $pipes, string $stdin, int $limit): array
    {
        foreach ($pipes as $pipe) {
            stream_set_blocking($pipe, false);
        }
        $stdout = '';
        $written = 0;
        $stderr = '';
        $input = $stdin;
        if ($input === '') {
            fclose($pipes[0]);
            unset($pipes[0]);
        }
        $status = null;
        while ($pipes !== []) {
            if (!isset($pipes[1]) && !isset($pipes[2])) {
                // Its output closed, it may still read its input; ended with its input unread, the rest has no reader.
                $status = proc_get_status($process);
                if (!$status['running']) {
                    break;
                }
            }
            $read = array_values(array_filter([$pipes[1] ?? null, $pipes[2] ?? null]));
            $write = isset($pipes[0]) ? [$pipes[0]] : [];
            $except = null;
            $ready = @stream_select($read, $write, $except, 0, self::WAIT_MICROSECONDS);
            if ($ready === false) {
                break;
            }
            if ($write !== [] && isset($pipes[0])) {
                $sent = @fwrite($pipes[0], $input);
                if ($sent === false || $sent >= strlen($input)) {
                    // Everything is written, or the tool stopped reading, which is fine.
                    fclose($pipes[0]);
                    unset($pipes[0]);
                } else {
                    $input = substr($input, $sent);
                }
            }
            foreach ($read as $pipe) {
                $chunk = fread($pipe, self::CHUNK_BYTES);
                $ended = $chunk === false || ($chunk === '' && feof($pipe));
                if ($pipe === ($pipes[1] ?? null)) {
                    if ($chunk !== false && $chunk !== '') {
                        $written += strlen($chunk);
                        if ($written <= $limit) {
                            $stdout .= $chunk;
                        }
                        if ($written > Contract::MAX_STDOUT) {
                            // Stop the tool rather than read on: what it wrote is already too much.
                            proc_terminate($process, self::SIGKILL);
                            $ended = true;
                        }
                    }
                    if ($ended) {
                        fclose($pipes[1]);
                        unset($pipes[1]);
                    }
                } else {
                    if ($chunk !== false && $chunk !== '') {
                        $stderr .= $chunk;
                        if (strlen($stderr) > 2 * (Contract::MAX_STDERR + 1)) {
                            $stderr = substr($stderr, -(Contract::MAX_STDERR + 1));
                        }
                    }
                    if ($ended) {
                        fclose($pipes[2]);
                        unset($pipes[2]);
                    }
                }
            }
        }
        foreach ($pipes as $pipe) {
            fclose($pipe);
        }
        // How it ended is known only from the first status that says it isn't running.
        while ($status === null || $status['running']) {
            $status = proc_get_status($process);
            if ($status['running']) {
                usleep(self::POLL_MICROSECONDS);
            }
        }
        proc_close($process);

        return [$stdout, $written, $stderr, $status];
    }

    /**
     * Whether `tool` is a program to start in `directory`: a path to an executable file, relative to it, or one a
     * directory of `path` holds.
     */
    private static function found(string $tool, string $directory, string $path): bool
    {
        if (str_contains($tool, '/')) {
            // A relative path is the tool's own directory's.
            $program = str_starts_with($tool, '/') ? $tool : "{$directory}/{$tool}";

            return is_file($program) && is_executable($program);
        }
        foreach (explode(PATH_SEPARATOR, $path) as $directory) {
            $candidate = ($directory === '' ? '.' : $directory) . '/' . $tool;
            if (is_file($candidate) && is_executable($candidate)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Refuses arguments a Windows batch file could not receive literally, without quoting their contents.
     *
     * @param list<string> $arguments
     */
    private static function checkBatchArguments(string $tool, array $arguments): void
    {
        if (preg_match('/\.(cmd|bat)$/i', $tool) !== 1) {
            return;
        }
        foreach ($arguments as $index => $argument) {
            if (strpbrk($argument, self::BATCH_SYNTAX) !== false) {
                throw new \InvalidArgumentException(
                    'Argument ' . ($index + 1) . ' of a batch file holds a character cmd.exe reads as syntax '
                        . '(" % & | < > ^ ! or a line break), which no argument list can pass to it as given: '
                        . 'run cmd.exe itself with the command line you mean, or a program rather than a batch file',
                );
            }
        }
    }
}
