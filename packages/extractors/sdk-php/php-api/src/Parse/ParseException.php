<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

/** Source this library can't read: a comment, string or block that never closes, or a declaration it can't follow. */
final class ParseException extends \RuntimeException
{
    /**
     * @param int $sourceLine the line it is about
     * @param string $reason why, without the line
     */
    public function __construct(public readonly int $sourceLine, public readonly string $reason)
    {
        parent::__construct("line {$sourceLine}: {$reason}");
    }
}
