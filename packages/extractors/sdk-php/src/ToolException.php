<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A tool `Request::run` ran that couldn't run to a usable result: it didn't start (`ToolNotStartedException`), failed
 * (`ToolFailedException`), wrote more than the extraction may read (`ToolOutputTooLargeException`), or wrote stdout
 * that isn't UTF-8. A failure's summary says only which tool and how, in the SDK's words, led by its purpose.
 */
class ToolException extends \RuntimeException
{
    /** The purpose the run was given, on one line: what the extractor was doing, in its author's words. */
    public readonly ?string $purpose;

    /**
     * @param string $tool the program, as the extractor named it
     * @param string $words what a failure's summary says of it: which tool and how, never what it wrote
     */
    public function __construct(
        string $message,
        public readonly string $tool,
        private readonly string $words,
        ?string $purpose = null,
        ?\Throwable $previous = null,
    ) {
        parent::__construct($message, 0, $previous);
        $this->purpose = Text::oneLine($purpose);
    }

    /** What a failure's summary says of it: which tool and how it ended, never what it was given or wrote. */
    final public function summaryWords(): string
    {
        return $this->words;
    }
}
