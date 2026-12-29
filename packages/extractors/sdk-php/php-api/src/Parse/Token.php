<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

/** One token of PHP source, with its line and the doc comment just before it. */
final readonly class Token
{
    public function __construct(
        public TokenKind $kind,
        public string $text,
        public int $line,
        /** The doc comment just before the token, if any. */
        public ?string $doc = null,
    ) {}

    /** Whether the token is the keyword or symbol `text`; keywords are matched without regard to case, as PHP does. */
    public function is(string $text): bool
    {
        return match ($this->kind) {
            TokenKind::Name => strlen($this->text) === strlen($text) && strcasecmp($this->text, $text) === 0,
            TokenKind::Symbol => $this->text === $text,
            default => false,
        };
    }
}
