<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

/** A SQL token: its kind, its text (a string's or quoted name's contents, unquoted) and its line. */
final readonly class SqlToken
{
    public function __construct(public SqlKind $kind, public string $text, public int $line) {}

    /** Whether it is the word `word`, without ASCII case. */
    public function is(string $word): bool
    {
        return $this->kind === SqlKind::Word && strcasecmp($this->text, $word) === 0;
    }

    public function punct(string $punct): bool
    {
        return $this->kind === SqlKind::Punct && $this->text === $punct;
    }

    /** A name, quoted or not. */
    public function name(): ?string
    {
        return $this->kind === SqlKind::Word || $this->kind === SqlKind::Quoted ? $this->text : null;
    }
}
