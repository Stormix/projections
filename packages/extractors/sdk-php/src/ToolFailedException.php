<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A tool that ran and failed: it exited with a status other than 0, or a signal stopped it. Its message ends with what
 * it said: the end of its stderr, else of its stdout.
 */
final class ToolFailedException extends ToolException
{
    /** What precedes the kept end of a longer output. */
    public const string OMITTED = "[earlier output omitted]\n";

    /** How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays inside the 4,096 characters of stderr the runner shows. */
    private const int SHOWN_BYTES = 3 * 1024;

    /** The signals whose numbers every POSIX system shares, by name. */
    private const array SIGNALS = [
        1 => 'SIGHUP',
        2 => 'SIGINT',
        3 => 'SIGQUIT',
        4 => 'SIGILL',
        5 => 'SIGTRAP',
        6 => 'SIGABRT',
        8 => 'SIGFPE',
        9 => 'SIGKILL',
        11 => 'SIGSEGV',
        13 => 'SIGPIPE',
        14 => 'SIGALRM',
        15 => 'SIGTERM',
    ];

    /** The end of what it said, as its message quotes it. */
    public readonly string $said;

    /**
     * @param int|null $exitCode the status it exited with, or null when a signal stopped it
     * @param int|null $signal the signal that stopped it, or null when it exited
     * @param string $stdout what it wrote to stdout, within its bound
     * @param string $stderr the end of what it wrote to stderr
     */
    public function __construct(
        string $tool,
        public readonly ?int $exitCode,
        public readonly ?int $signal,
        public readonly string $stdout,
        public readonly string $stderr,
        ?string $purpose = null,
    ) {
        $words = $signal === null ? "{$tool} exited with exit code {$exitCode}" : "{$tool} was stopped by " . self::signalName($signal);
        $this->said = self::saidOf($stdout, $stderr);
        parent::__construct($this->said === '' ? $words : "{$words}: {$this->said}", $tool, $words, $purpose);
    }

    /** What stopped a process, said after `was stopped by`: its POSIX-standard name (`SIGKILL`), else `signal` and its number. */
    public static function signalName(int $signal): string
    {
        return self::SIGNALS[$signal] ?? "signal {$signal}";
    }

    /** What a failed tool said: the end of its stderr or, for a tool that reports errors on stdout, of its stdout. */
    private static function saidOf(string $stdout, string $stderr): string
    {
        $own = str_starts_with($stderr, self::OMITTED) ? substr($stderr, strlen(self::OMITTED)) : $stderr;
        $said = trim($own) === '' && trim($stdout) !== '' ? $stdout : $stderr;

        return trim(self::tail(ltrim($said, "\r\n"), self::SHOWN_BYTES));
    }

    /**
     * The last `maximum` bytes of `data`, from the start of a line, after a note when anything was left out: a line the
     * cut falls inside is left out whole, since its end alone can hold what its start would have marked, such as a URL's
     * password without its `://`.
     */
    public static function tail(string $data, int $maximum): string
    {
        if (strlen($data) <= $maximum) {
            return Text::wellFormed($data);
        }
        $kept = substr($data, -$maximum);
        if ($data[strlen($data) - $maximum - 1] !== "\n") {
            $newline = strpos($kept, "\n");
            $kept = $newline === false ? '' : substr($kept, $newline + 1);
        }

        return self::OMITTED . Text::wellFormed($kept);
    }
}
