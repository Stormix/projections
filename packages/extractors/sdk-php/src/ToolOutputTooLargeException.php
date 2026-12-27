<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A tool that wrote more to stdout than the extraction may read, or than its run allowed (`maxStdout`): its message
 * says which setting raises the limit (the run's `maxStdout` or the definition's `execution.maxOutputBytes`), or that
 * none can.
 */
final class ToolOutputTooLargeException extends ToolException
{
    /** A kibibyte and a mebibyte, for sizes said to people. */
    private const int KIBIBYTE = 1024;

    private const int MEBIBYTE = 1024 * 1024;

    /**
     * @param int $limit the most it could write: the run's own `maxStdout`, when that was lower, else the extraction's
     * @param int|null $written how much it wrote, or null when that was more than `Contract::MAX_STDOUT`
     * @param int|null $extractionLimit the extraction's limit when the run's own, lower `maxStdout` was `limit`
     */
    public function __construct(
        string $tool,
        public readonly int $limit,
        public readonly ?int $written,
        ?string $purpose = null,
        public readonly ?int $extractionLimit = null,
    ) {
        $words = self::described($tool, $limit, $written, $extractionLimit);
        parent::__construct($words, $tool, $words, $purpose);
    }

    /** What `tool` writing `written` bytes past `limit` says, and which setting raises it. */
    private static function described(string $tool, int $limit, ?int $written, ?int $extractionLimit): string
    {
        $most = Contract::MAX_STDOUT;
        $mostSize = self::size($most);
        if ($written === null) {
            return "{$tool} wrote more than {$most} bytes ({$mostSize}) to stdout, the most execution.maxOutputBytes may allow: "
                . 'narrow what the projection extracts (its inputs or execution.scope) or split it into several';
        }
        $wrote = "{$tool} wrote {$written} bytes (" . self::size($written) . ') to stdout';
        if ($extractionLimit === null) {
            return "{$wrote}, more than the extraction's limit of {$limit} bytes (" . self::size($limit) . '), which '
                . "execution.maxOutputBytes sets: set execution.maxOutputBytes to at least {$written} (it may be up to {$most}, {$mostSize})";
        }
        $over = "{$wrote}, more than the command's limit of {$limit} bytes (" . self::size($limit) . '), which its maxStdout sets';
        if ($written <= $extractionLimit) {
            return "{$over}: set maxStdout to at least {$written} (it may be up to the extraction's limit of {$extractionLimit} bytes, "
                . self::size($extractionLimit) . ')';
        }

        return "{$over}: set maxStdout and execution.maxOutputBytes to at least {$written} (execution.maxOutputBytes may be up "
            . "to {$most}, {$mostSize})";
    }

    /** `count` bytes for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`. */
    private static function size(int $count): string
    {
        if ($count >= self::MEBIBYTE && $count % self::MEBIBYTE === 0) {
            return intdiv($count, self::MEBIBYTE) . ' MiB';
        } elseif ($count >= self::MEBIBYTE) {
            return sprintf('%.1f MiB', $count / self::MEBIBYTE);
        } elseif ($count >= self::KIBIBYTE) {
            return intdiv($count, self::KIBIBYTE) . ' KiB';
        } else {
            return "{$count} bytes";
        }
    }
}
