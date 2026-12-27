<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

use GitHubNext\Projections\Extractor\Schema\Extraction;

/**
 * An extractor's entry point: `Extractor::run` reads the request on stdin, runs the extractor and publishes its
 * extraction, or a failure report in the SDK's words.
 *
 * ```php
 * Extractor::run(function (Request $request): Extraction {
 *     $entities = [];
 *     foreach ($request->files() as $path) {
 *         $entities[] = new Entity(id: "file:{$path}", kind: 'file', label: $path);
 *     }
 *
 *     return new Extraction(entities: $entities);
 * });
 * ```
 *
 * The extraction is finished first (its items checked and in order, the subject's presence filled in, the warnings
 * beside it) and published where the runner asked for it. Every error is a
 * failure report instead, with the warnings so far: an `ExtractorFailedException` (`Extractor::fail`) as it says, any
 * other in the SDK's words alone (which stage failed, how a tool `Request::run` ran ended, or the error's class), never
 * its message, which can hold a tool's output or a secret. The whole error goes to stderr, the run's log, and the
 * extractor exits with status 1. **To share why, throw `Extractor::fail` with a reason in your own words**, keeping tool
 * output and secrets out of it.
 */
final class Extractor
{
    /** The status an extractor exits with when it fails. */
    private const int FAILED = 1;

    /** The PHP errors that end a script, which no `catch` sees: the shutdown reports them. */
    private const int FATAL = E_ERROR | E_PARSE | E_CORE_ERROR | E_COMPILE_ERROR | E_USER_ERROR | E_RECOVERABLE_ERROR;

    /** The levels of PHP's diagnostics that don't end the script: the ones `runWith` writes to its stderr. */
    private const int DIAGNOSTICS = E_WARNING | E_NOTICE | E_DEPRECATED | E_USER_WARNING | E_USER_NOTICE | E_USER_DEPRECATED;

    /** The request `runWith` is running, for a fatal error's report: where it goes, and the warnings so far. */
    private static ?Request $running = null;

    private function __construct() {}

    /**
     * Runs `extract` as the extractor process, then exits with its status: 0, or 1 when it failed. PHP's own warnings
     * and notices go to stderr, the run's log, never to stdout, where the runner may read the extraction.
     *
     * @param callable(Request): (Extraction|array<string, mixed>|\stdClass) $extract the extractor: the request in, the
     *     extraction out, as an `Extraction` or its fields
     * @param Summaries $summaries what a failure's summary shares of an error the extractor doesn't throw with `fail`:
     *     only the SDK's words by default
     */
    public static function run(callable $extract, Summaries $summaries = Summaries::Sdk): never
    {
        ini_set('display_errors', 'stderr');
        $published = false;
        register_shutdown_function(static function () use (&$published): void {
            // A fatal error ends the script past every `catch`: its report, where the runner asked for the document,
            // unless the extractor's document went out.
            $error = error_get_last();
            if (!$published && $error !== null && ($error['type'] & self::FATAL) !== 0) {
                try {
                    $report = Json::encode(self::report(new ExtractorFailedException(Messages::EXTRACTOR_FAILED), self::$running?->warnings() ?? []), JSON_INVALID_UTF8_SUBSTITUTE);
                    Publishing::publish(Publishing::target(self::$running), $report, STDOUT);
                } catch (\Throwable) {
                    // Neither can take it; the error itself is on stderr.
                }
            }
        });
        $status = self::runWith($extract, STDIN, STDOUT, STDERR, $summaries);
        $published = true;
        exit($status);
    }

    /**
     * Runs `extract` as `run` does, on the request in `stdin`, writing to `stdout` and `stderr`, and returns the status it
     * would exit with: to test an extractor, or to run one in a process that does more.
     *
     * @param callable(Request): (Extraction|array<string, mixed>|\stdClass) $extract
     * @param resource $stdin the request
     * @param resource $stdout where its extraction or failure report goes, when the request names no result file
     * @param resource $stderr where its warnings and whole error go
     *
     * @return int 0, or 1 when it failed
     */
    public static function runWith(callable $extract, $stdin, $stdout, $stderr, Summaries $summaries = Summaries::Sdk): int
    {
        // PHP's warnings and notices go to `stderr` while it runs, never where PHP displays them, which may be stdout.
        set_error_handler(static function (int $level, string $message, string $file, int $line) use ($stderr): bool {
            if ((error_reporting() & $level) !== 0) {
                @fwrite($stderr, sprintf("PHP %s:  %s in %s on line %d\n", self::level($level), $message, $file, $line));
            }

            return true;
        }, self::DIAGNOSTICS);
        try {
            return self::runIn($extract, $stdin, $stdout, $stderr, $summaries);
        } finally {
            restore_error_handler();
        }
    }

    /** What PHP calls a diagnostic of `level`, as it shows one. */
    private static function level(int $level): string
    {
        return match ($level) {
            E_NOTICE, E_USER_NOTICE => 'Notice',
            E_DEPRECATED, E_USER_DEPRECATED => 'Deprecated',
            default => 'Warning',
        };
    }

    /**
     * @param callable(Request): (Extraction|array<string, mixed>|\stdClass) $extract
     * @param resource $stdin
     * @param resource $stdout
     * @param resource $stderr
     */
    private static function runIn(callable $extract, $stdin, $stdout, $stderr, Summaries $summaries): int
    {
        $request = null;
        try {
            $request = Request::readStream($stdin);
            self::$running = $request;
            $request->logTo($stderr);
            $document = $request->encode($request->finish($extract($request)));
            $target = Publishing::target($request);
            if ($target !== null && strlen($document) > $target->maxBytes) {
                // More than the runner reads: the extractor fails saying so instead, in the shared words.
                throw self::fail(Words::say(Messages::RESULT_TOO_LARGE, ['bytes' => strlen($document), 'maxBytes' => $target->maxBytes]));
            }
            Publishing::publish($target, $document, $stdout);

            return 0;
        } catch (\Throwable $error) {
            // A stage's failure arrives wrapped in its stage's; the report is the failure's, stderr says which stage.
            $failure = self::failureIn($error) ?? new ExtractorFailedException(FailureSummary::of($error, $summaries));
            // The report first, from the SDK's words alone: what logging the error runs (its __toString) is its own code,
            // which mustn't keep the report from being written.
            try {
                $report = Json::encode(self::report($failure, $request?->warnings() ?? []), JSON_INVALID_UTF8_SUBSTITUTE);
                Publishing::publish(Publishing::target($request), $report, $stdout);
            } catch (\Throwable) {
                // A stream whose reader has gone can't take the report; stderr still says why.
            }
            self::error($stderr, self::shown($error));

            return self::FAILED;
        }
    }

    /**
     * `extraction` checked and normalized as `Request::finish` does it, without what a request found of its subject:
     * its `protocolVersion` and `schema`, its items listed in order of ID and each checked for its basic shape, no ID
     * shared, and its null optional fields left out. Read an extraction with it to compare it as the runner reads it.
     *
     * @param Extraction|array<string, mixed>|\stdClass $extraction
     *
     * @throws \InvalidArgumentException it isn't a well-formed extraction
     */
    public static function normalize(Extraction|array|\stdClass $extraction): \stdClass
    {
        return Normalization::normalize($extraction);
    }

    /**
     * The failure to throw when the extractor fails for `summary`, the first error it found being `first` (a
     * `Diagnostic`, a message, or its fields): `throw Extractor::fail('The build failed with 2 errors', $first);`.
     *
     * @param string $summary why, in your words: shared beyond the run's log, so keep tool output and secrets out of it
     * @param Diagnostic|string|array<string, mixed>|\stdClass|null $first
     *
     * @throws \InvalidArgumentException the summary is blank, or `first` isn't a diagnostic
     */
    public static function fail(string $summary, Diagnostic|string|array|\stdClass|null $first = null): ExtractorFailedException
    {
        if (Text::blank($summary)) {
            throw new \InvalidArgumentException(Words::say(Messages::FAIL_NEEDS_SUMMARY, [
                'function' => 'Extractor::fail()',
                'summary' => Words::quoted($summary),
            ]));
        }

        return new ExtractorFailedException($summary, $first === null ? null : Diagnostic::from($first, 'The first error'));
    }

    /**
     * Writes `args` to stderr, the run's log, separated by spaces, on a line of their own: a string as it is, anything
     * else as JSON. The way to write diagnostics: stdout may be where the runner reads the extraction, but stderr is
     * always the log. A warning that should be shown with the projection is `Request::warn`'s, which reports it in the
     * extraction.
     */
    public static function log(mixed ...$args): void
    {
        $words = array_map(static fn (mixed $arg): string => is_string($arg) || $arg instanceof \Stringable ? (string) $arg : Words::quoted($arg), $args);
        @fwrite(STDERR, implode(' ', $words) . "\n");
    }

    /**
     * The failure report for `failure` and `warnings`.
     *
     * @param list<Diagnostic> $warnings
     *
     * @internal
     */
    public static function report(ExtractorFailedException $failure, array $warnings): \stdClass
    {
        $report = new \stdClass();
        $report->protocolVersion = Contract::PROTOCOL_VERSION;
        $report->failure = Json::set(['summary' => $failure->summary, 'first' => $failure->first]);
        if ($warnings !== []) {
            $report->warnings = $warnings;
        }

        return $report;
    }

    /** The `ExtractorFailedException` `error` is or follows from, if any. */
    private static function failureIn(\Throwable $error): ?ExtractorFailedException
    {
        for ($at = $error, $depth = 0; $at !== null && $depth < FailureSummary::MAX_CAUSES; $at = $at->getPrevious(), $depth++) {
            if ($at instanceof ExtractorFailedException) {
                return $at;
            }
        }

        return null;
    }

    /** `error` as the log shows it, with its class, message, stack and previous ones; its message when that can't be had. */
    private static function shown(\Throwable $error): string
    {
        try {
            return rtrim((string) $error);
        } catch (\Throwable) {
            return $error->getMessage();
        }
    }

    /**
     * Writes `error: message` to `stderr`, bounded as the runner reads it.
     *
     * @param resource $stderr
     */
    private static function error($stderr, string $message): void
    {
        $line = Text::wellFormed("error: {$message}");
        if (strlen($line) > Contract::MAX_ERROR_BYTES) {
            // Whole characters, and a word the cut falls inside left out: a URL cut before its `@host` would keep
            // credentials the runner's redaction can't recognize.
            $kept = Text::cut($line, Contract::MAX_ERROR_BYTES);
            if (!Text::isWhiteSpace(substr($line, strlen($kept), 1))) {
                $kept = preg_replace('/[^' . Text::WHITE_SPACE . ']*$/u', '', $kept) ?? $kept;
            }
            $line = rtrim($kept);
        }
        @fwrite($stderr, "{$line}\n");
        @fflush($stderr);
    }
}
