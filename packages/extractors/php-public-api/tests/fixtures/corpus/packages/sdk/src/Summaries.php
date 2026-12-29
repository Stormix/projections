<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * What a failure report's summary shares of an error the extractor didn't throw with `Extractor::fail`
 * (.decisions/0034-failure-summaries-are-the-sdks-words.md). Either way the whole error goes to stderr, the run's log.
 */
enum Summaries
{
    /** Only the SDK's words: which stage failed, how a tool the SDK ran ended, or the error's class. The default. */
    case Sdk;

    /**
     * The error's message, then its previous ones', outermost first, a failed tool still said only in the SDK's words.
     * Choosing it designates your errors' messages for output, shared beyond the run's log (a pull request comment, a
     * CI artifact): you are responsible for none of them holding a tool's output or a secret.
     */
    case Messages;
}
