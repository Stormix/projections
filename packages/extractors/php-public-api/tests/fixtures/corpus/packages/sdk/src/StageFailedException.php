<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A pipeline's stage failed: `The stage \`<name>\` failed`, with the stage's error as its previous one. A failure's
 * summary says these words, the SDK's own, for a stage the pipeline ran, never what its error says.
 */
final class StageFailedException extends \RuntimeException
{
    public function __construct(
        /** The stage that failed. */
        public readonly string $stage,
        \Throwable $previous,
    ) {
        parent::__construct(self::words($stage), 0, $previous);
    }

    /** What a failure's summary says of the stage `stage` failing. */
    public static function words(string $stage): string
    {
        return "The stage `{$stage}` failed";
    }
}
