<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

use GitHubNext\Projections\PhpApi\Declaration;
use GitHubNext\Projections\PhpApi\Doc;

/**
 * Reads the declarations of one PHP file from its tokens: namespaces, classes, interfaces, traits and enums with their
 * members, functions and namespace constants. Bodies are skipped, balanced, without being read; a declaration inside a
 * control block (`if (! function_exists('collect')) { function collect() … }`) is read as the file's own.
 */
final class Parser
{
    use Statements;
    use Members;
    use Signatures;

    /** Symbols that open a bracketed group. */
    private const array OPENERS = ['(', '[', '{', '#['];

    /** Symbols that close a bracketed group. */
    private const array CLOSERS = [')', ']', '}'];

    private int $i = 0;
    private string $namespace = '';
    /** @var list<Declaration> */
    private array $found = [];

    /** @param list<Token> $tokens */
    private function __construct(private readonly array $tokens) {}

    /**
     * The declarations of a file's `tokens`, in order.
     *
     * @param list<Token> $tokens
     *
     * @return list<Declaration>
     *
     * @throws ParseException a file this parser can't read, naming the line
     */
    public static function declarations(array $tokens): array
    {
        $parser = new self($tokens);
        $parser->statements(false);

        return $parser->found;
    }

    private function peek(int $offset): ?Token
    {
        return $this->tokens[$this->i + $offset] ?? null;
    }

    private function at(string $text): bool
    {
        return $this->peek(0)?->is($text) ?? false;
    }

    private function line(): int
    {
        $token = $this->peek(0) ?? ($this->tokens === [] ? null : $this->tokens[count($this->tokens) - 1]);

        return $token?->line ?? 1;
    }

    private function error(string $message): ParseException
    {
        return new ParseException($this->line(), $message);
    }

    private function eat(string $text): bool
    {
        $found = $this->at($text);
        if ($found) {
            $this->i++;
        }

        return $found;
    }

    private function expect(string $text): void
    {
        if ($this->eat($text)) {
            return;
        }
        $token = $this->peek(0);
        $found = $token === null ? 'the end of the file' : "`{$token->text}`";
        throw $this->error("expected `{$text}`, found {$found}");
    }

    private function name(): Token
    {
        $token = $this->peek(0);
        if ($token !== null && $token->kind === TokenKind::Name) {
            $this->i++;
            return $token;
        }
        throw $this->error('expected a name');
    }

    private static function opens(Token $token): bool
    {
        return $token->kind === TokenKind::Symbol && in_array($token->text, self::OPENERS, true);
    }

    private static function closes(Token $token): bool
    {
        return $token->kind === TokenKind::Symbol && in_array($token->text, self::CLOSERS, true);
    }

    /**
     * The tokens up to the first of `stops` outside brackets, which is left unread; brackets are read through balanced.
     * Fails at the end of the file.
     *
     * @param list<string> $stops
     *
     * @return list<Token>
     */
    private function until(array $stops): array
    {
        $start = $this->i;
        $depth = 0;
        while (true) {
            $token = $this->peek(0);
            if ($token === null) {
                $at = $this->tokens[min($start, count($this->tokens) - 1)];
                throw new ParseException($at->line, 'a declaration or statement is never ended');
            }
            if ($depth === 0) {
                foreach ($stops as $stop) {
                    if ($token->is($stop)) {
                        return array_slice($this->tokens, $start, $this->i - $start);
                    }
                }
            }
            if (self::opens($token)) {
                $depth++;
            } elseif (self::closes($token)) {
                if ($depth === 0) {
                    throw $this->error("unexpected `{$token->text}`");
                }
                $depth--;
            }
            $this->i++;
        }
    }

    /**
     * A bracketed group from its opener past its closer; its inner tokens.
     *
     * @return list<Token>
     */
    private function group(): array
    {
        $opener = $this->peek(0) ?? throw $this->error('expected a bracket');
        $closer = match ($opener->text) {
            '(' => ')',
            '[', '#[' => ']',
            '{' => '}',
            default => throw $this->error('expected a bracket'),
        };
        $this->i++;
        $inner = $this->until([$closer]);
        $this->i++;

        return $inner;
    }

    /** The doc comment on the tokens from `start` to the current one: the last, nearest the declaration. */
    private function doc(int $start): Doc
    {
        $end = min($this->i + 1, count($this->tokens));
        for ($index = $end - 1; $index >= $start; $index--) {
            if ($this->tokens[$index]->doc !== null) {
                return Doc::read($this->tokens[$index]->doc);
            }
        }

        return Doc::read(null);
    }

    /**
     * The attribute groups at the current token (`#[A, B(1)]`), each attribute written alone (`#[A]`, `#[B(1)]`).
     *
     * @return list<string>
     */
    private function attributes(): array
    {
        $found = [];
        while ($this->at('#[')) {
            foreach (self::split($this->group()) as $part) {
                if ($part !== []) {
                    $found[] = '#[' . Printer::expression($part) . ']';
                }
            }
        }

        return $found;
    }

    /**
     * `tokens` split at its commas outside brackets.
     *
     * @param list<Token> $tokens
     *
     * @return list<list<Token>>
     */
    private static function split(array $tokens): array
    {
        $parts = [];
        $depth = 0;
        $start = 0;
        foreach ($tokens as $index => $token) {
            if ($token->kind !== TokenKind::Symbol) {
                continue;
            } elseif (in_array($token->text, self::OPENERS, true)) {
                $depth++;
            } elseif (in_array($token->text, self::CLOSERS, true)) {
                $depth = max(0, $depth - 1);
            } elseif ($depth === 0 && $token->text === ',') {
                $parts[] = array_slice($tokens, $start, $index - $start);
                $start = $index + 1;
            }
        }
        $parts[] = array_slice($tokens, $start);

        return $parts;
    }

    /**
     * The names of a list (`extends A, \B\C`), as written.
     *
     * @param list<Token> $tokens
     *
     * @return list<string>
     */
    private static function names(array $tokens): array
    {
        $names = [];
        foreach ($tokens as $token) {
            if ($token->kind === TokenKind::Name) {
                $names[] = $token->text;
            }
        }

        return $names;
    }
}
