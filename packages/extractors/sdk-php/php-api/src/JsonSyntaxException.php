<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** Text that isn't JSON: why, and where (`EOF while parsing a value at line 2 column 0`). */
final class JsonSyntaxException extends \RuntimeException
{
    public function __construct(public readonly string $reason, public readonly int $jsonLine, public readonly int $jsonColumn)
    {
        parent::__construct("{$reason} at line {$jsonLine} column {$jsonColumn}");
    }
}
