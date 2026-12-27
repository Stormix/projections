<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The extractor failed, for a reason in its author's words: `throw Extractor::fail('No composer.json in the project')`.
 * The entry point writes its summary, and its first error when it has one, as the failure report, whatever caused it.
 */
final class ExtractorFailedException extends \RuntimeException
{
    /**
     * @param string $summary why, in the author's words: shared beyond the run's log, so it holds no tool output or secret
     * @param Diagnostic|null $first the first error the extractor found, located where known
     */
    public function __construct(
        public readonly string $summary,
        public readonly ?Diagnostic $first = null,
        ?\Throwable $previous = null,
    ) {
        $stop = preg_match('/[.!?:]$/', $summary) === 1 ? '' : '.';
        parent::__construct($first === null ? $summary : "{$summary}{$stop} First: {$first}", 0, $previous);
    }
}
