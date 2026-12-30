<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

use GitHubNext\Projections\PhpApi\Unicode;

/**
 * Splits PHP source into tokens with their lines. Inline HTML outside `<?php … ?>` is skipped and `?>` ends a statement
 * as `;` does. Comments are dropped, except that the last doc comment (`/** … *\/`) before a token is kept on it; string
 * literals, heredocs and nowdocs are kept whole, so nothing inside them is read as code. Qualified names
 * (`\Acme\Ledger`, `namespace\Entry`) are one token. It reads characters, never runs PHP, and needs no `tokenizer`.
 */
final class Lexer
{
    /** The operators made of several characters, longest first so the longest that matches wins. */
    private const array SYMBOLS = [
        '<=>', '===', '!==', '**=', '...', '<<=', '>>=', '??=', '?->', '#[', '::', '->', '=>', '==', '!=', '<>', '<=', '>=', '&&', '||', '??',
        '?:', '<<', '>>', '**', '++', '--', '+=', '-=', '*=', '/=', '.=', '%=', '&=', '|=', '^=', '(', ')', '[', ']', '?',
    ];

    private int $i = 0;
    private int $line = 1;
    private ?string $doc = null;
    /** @var list<Token> */
    private array $tokens = [];
    private readonly int $length;

    private function __construct(private readonly string $source)
    {
        $this->length = strlen($source);
    }

    /**
     * The tokens of PHP `source`, which is UTF-8.
     *
     * @return list<Token>
     *
     * @throws ParseException a comment, string or heredoc never closes
     */
    public static function tokens(string $source): array
    {
        $lexer = new self($source);
        $lexer->run();

        return $lexer->tokens;
    }

    /** Whether the character `c` may start a name: a letter, `_`, or any character outside ASCII. */
    private static function nameStart(?string $c): bool
    {
        return $c !== null && (strlen($c) > 1 || $c === '_' || Unicode::isAsciiLetter($c) || ord($c) >= 0x80);
    }

    /** Whether the character `c` may be in a name: a letter, a digit, `_`, or any character outside ASCII. */
    private static function nameChar(?string $c): bool
    {
        return self::nameStart($c) || Unicode::isAsciiDigit($c);
    }

    /** The character at the byte `at`, or null past the end. */
    private function charAt(int $at): ?string
    {
        if ($at >= $this->length) {
            return null;
        }
        $width = Unicode::width($this->source[$at]);

        return $width === 1 ? $this->source[$at] : substr($this->source, $at, $width);
    }

    /** The character `offset` characters after the current one, or null past the end. */
    private function peek(int $offset): ?string
    {
        $at = $this->i;
        for ($step = 0; $step < $offset; $step++) {
            if ($at >= $this->length) {
                return null;
            }
            $at += Unicode::width($this->source[$at]);
        }

        return $this->charAt($at);
    }

    /** Whether the source at the current character starts with `text`, which is ASCII. */
    private function startsWith(string $text): bool
    {
        return $this->i + strlen($text) <= $this->length && substr_compare($this->source, $text, $this->i, strlen($text)) === 0;
    }

    /** Whether the source at the current character starts with `text`, which is ASCII, ignoring ASCII case. */
    private function startsWithIgnoringCase(string $text): bool
    {
        return $this->i + strlen($text) <= $this->length && strncasecmp(substr($this->source, $this->i, strlen($text)), $text, strlen($text)) === 0;
    }

    private function advance(): ?string
    {
        $c = $this->charAt($this->i);
        if ($c === null) {
            return null;
        }
        $this->i += strlen($c);
        if ($c === "\n") {
            $this->line++;
        }

        return $c;
    }

    private function text(int $from): string
    {
        return substr($this->source, $from, $this->i - $from);
    }

    private function push(TokenKind $kind, string $text, int $line): void
    {
        $this->tokens[] = new Token($kind, $text, $line, $this->doc);
        $this->doc = null;
    }

    /** Skips inline HTML to the next `<?php` or `<?=` (or a short `<?`), past it. */
    private function html(): void
    {
        while ($this->i < $this->length) {
            if ($this->startsWithIgnoringCase('<?php')) {
                $this->i += strlen('<?php');
                return;
            } elseif ($this->startsWith('<?')) {
                $this->i += $this->startsWith('<?=') ? strlen('<?=') : strlen('<?');
                return;
            }
            $this->advance();
        }
    }

    private function run(): void
    {
        $this->html();
        while (($c = $this->charAt($this->i)) !== null) {
            $line = $this->line;
            $start = $this->i;
            if (Unicode::isWhitespace($c)) {
                $this->advance();
            } elseif ($this->startsWith('?>')) {
                $this->i += strlen('?>');
                $this->push(TokenKind::Symbol, ';', $line);
                $this->html();
            } elseif ($this->startsWith('/*')) {
                $this->blockComment($line);
            } elseif ($this->startsWith('//') || ($c === '#' && $this->peek(1) !== '[')) {
                while (($next = $this->charAt($this->i)) !== null && $next !== "\n" && !$this->startsWith('?>')) {
                    $this->advance();
                }
            } elseif ($c === '$' && self::nameStart($this->peek(1))) {
                $this->advance();
                $from = $this->i;
                while (self::nameChar($this->charAt($this->i))) {
                    $this->advance();
                }
                $this->push(TokenKind::Variable, $this->text($from), $line);
            } elseif (self::nameStart($c) || ($c === '\\' && self::nameStart($this->peek(1)))) {
                $this->name();
                $this->push(TokenKind::Name, $this->text($start), $line);
            } elseif (Unicode::isAsciiDigit($c) || ($c === '.' && Unicode::isAsciiDigit($this->peek(1)))) {
                $this->number();
                $this->push(TokenKind::Number, $this->text($start), $line);
            } elseif ($c === "'" || $c === '"' || $c === '`') {
                $this->quoted($c, $line);
                $this->push(TokenKind::Text, $this->text($start), $line);
            } elseif ($this->startsWith('<<<') && $this->heredoc($line)) {
                $this->push(TokenKind::Text, Unicode::trimEnd($this->text($start)), $line);
            } else {
                $symbol = $c;
                foreach (self::SYMBOLS as $candidate) {
                    if ($this->startsWith($candidate)) {
                        $symbol = $candidate;
                        break;
                    }
                }
                $this->i += strlen($symbol);
                $this->push(TokenKind::Symbol, $symbol, $line);
            }
        }
    }

    private function blockComment(int $line): void
    {
        $start = $this->i;
        $doc = $this->startsWith('/**') && $this->peek(3) !== '/';
        $this->i += strlen('/*');
        while (!$this->startsWith('*/')) {
            if ($this->advance() === null) {
                throw new ParseException($line, 'a comment is never closed');
            }
        }
        $this->i += strlen('*/');
        if ($doc) {
            $this->doc = $this->text($start);
        }
    }

    /** A name, with the namespace separators and further names of a qualified name. */
    private function name(): void
    {
        while (true) {
            if ($this->charAt($this->i) === '\\') {
                $this->advance();
            }
            while (self::nameChar($this->charAt($this->i))) {
                $this->advance();
            }
            if (!($this->charAt($this->i) === '\\' && self::nameStart($this->peek(1)))) {
                return;
            }
        }
    }

    private function number(): void
    {
        while (($c = $this->charAt($this->i)) !== null) {
            $previous = $this->i > 0 ? $this->source[$this->i - 1] : null;
            $exponentSign = ($c === '+' || $c === '-') && ($previous === 'e' || $previous === 'E') && !$this->hexadecimal();
            if (Unicode::isAlphanumeric($c) || $c === '_' || $exponentSign || ($c === '.' && Unicode::isAsciiDigit($this->peek(1)))) {
                $this->advance();
            } else {
                return;
            }
        }
    }

    /** Whether the number being read is hexadecimal, where `e` is a digit rather than an exponent. */
    private function hexadecimal(): bool
    {
        $start = $this->i;
        while ($start > 0) {
            $before = $start - 1;
            while ($before > 0 && (ord($this->source[$before]) & 0xC0) === 0x80) {
                $before--;
            }
            if (!Unicode::isAlphanumeric(substr($this->source, $before, $start - $before))) {
                break;
            }
            $start = $before;
        }
        $prefix = substr($this->source, $start, 2);

        return $prefix === '0x' || $prefix === '0X';
    }

    /**
     * A quoted string from its opening `quote` past its closing one. In double quotes and backticks, an interpolated
     * `{$…}` is read through, strings and all, so a quote inside it doesn't end the string.
     */
    private function quoted(string $quote, int $line): void
    {
        $this->advance();
        while (true) {
            $c = $this->advance();
            if ($c === null) {
                throw new ParseException($line, 'a string is never closed');
            } elseif ($c === '\\') {
                $this->advance();
            } elseif ($c === $quote) {
                return;
            } elseif ($c === '{' && $quote !== "'" && $this->charAt($this->i) === '$') {
                $this->interpolation($line);
            }
        }
    }

    /** The code of a `{$…}` interpolation, past its closing brace. */
    private function interpolation(int $line): void
    {
        $depth = 1;
        while ($depth > 0) {
            $c = $this->charAt($this->i);
            if ($c === null) {
                throw new ParseException($line, 'a string is never closed');
            } elseif ($c === "'" || $c === '"') {
                $this->quoted($c, $line);
            } else {
                $this->advance();
                if ($c === '{') {
                    $depth++;
                } elseif ($c === '}') {
                    $depth--;
                }
            }
        }
    }

    /**
     * A heredoc or nowdoc, `<<<ID` (or `<<<"ID"`, `<<<'ID'`) to the line whose first text is `ID`; false, reading
     * nothing, when `<<<` starts no heredoc.
     */
    private function heredoc(int $line): bool
    {
        $at = $this->i + strlen('<<<');
        while ($at < $this->length && ($this->source[$at] === ' ' || $this->source[$at] === "\t")) {
            $at++;
        }
        $quote = $at < $this->length && ($this->source[$at] === '"' || $this->source[$at] === "'") ? $this->source[$at] : null;
        if ($quote !== null) {
            $at++;
        }
        $from = $at;
        while (self::nameChar($this->charAt($at))) {
            $at += Unicode::width($this->source[$at]);
        }
        if ($from === $at) {
            return false;
        }
        $label = substr($this->source, $from, $at - $from);
        if ($quote !== null) {
            if ($this->charAt($at) !== $quote) {
                return false;
            }
            $at++;
        }
        $after = $this->charAt($at);
        if ($after !== "\n" && $after !== "\r") {
            return false;
        }
        while ($this->i < $at) {
            $this->advance();
        }
        while (true) {
            // At the start of a line: is its first text the closing label?
            while (($c = $this->charAt($this->i)) !== null && $c !== "\n") {
                $this->advance();
            }
            if ($this->advance() === null) {
                throw new ParseException($line, "the heredoc {$label} is never closed");
            }
            $offset = 0;
            while ($this->i + $offset < $this->length && ($this->source[$this->i + $offset] === ' ' || $this->source[$this->i + $offset] === "\t")) {
                $offset++;
            }
            $closes = $this->i + $offset + strlen($label) <= $this->length
                && substr_compare($this->source, $label, $this->i + $offset, strlen($label)) === 0
                && !self::nameChar($this->charAt($this->i + $offset + strlen($label)));
            if ($closes) {
                $this->i += $offset + strlen($label);
                return true;
            }
        }
    }
}
