<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A token of PHP source, where it is and what it says. */
final readonly class Token
{
    public function __construct(
        public TokenKind $kind,
        /** Exactly as written (`?>` for the `;` it stands for). */
        public string $text,
        /**
         * A string's decoded contents (escapes decoded as its quotes decode them, a heredoc's closing indentation
         * removed, interpolations kept as written); otherwise the same as `text`.
         */
        public string $value,
        /** The 1-based line of its first byte. */
        public int $line,
        /** Its first byte's offset in the source. */
        public int $start,
        /** The offset just past its last byte. */
        public int $end,
        /** Whether whitespace or a comment precedes it. */
        public bool $spaced,
        /** A string's: whether it interpolates variables. */
        public bool $interpolated = false,
    ) {}

    /** Whether it is the punctuation `punct`. */
    public function is(string $punct): bool
    {
        return $this->kind === TokenKind::Punct && $this->text === $punct;
    }

    /** Whether it is the name `word`, compared as PHP compares keywords: without case. */
    public function isWord(string $word): bool
    {
        return $this->kind === TokenKind::Name && strcasecmp($this->text, $word) === 0;
    }
}
