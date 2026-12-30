<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

use GitHubNext\Projections\Laravel\Unicode;

/**
 * PHP source as tokens: names (qualified ones whole), variables, numbers, strings (single- and double-quoted, heredocs,
 * nowdocs and backticks, with their decoded contents), doc comments, attribute openers and punctuation. Other comments
 * and whitespace are dropped, each token recording whether any preceded it; text outside `<?php … ?>` is skipped, and
 * `?>` ends a statement as `;` would.
 *
 * @internal
 */
final class Lexer
{
    use Strings;

    /** Operators and punctuation, longest first so the longest match wins. */
    private const array PUNCTUATION = [
        '<<=', '>>=', '**=', '...', '<=>', '===', '!==', '??=', '?->', '++', '--', '->', '=>', '::', '==', '!=', '<>', '<=',
        '>=', '&&', '||', '??', '+=', '-=', '*=', '/=', '.=', '%=', '&=', '|=', '^=', '<<', '>>', '**', '+', '-', '*', '/',
        '%', '=', '<', '>', '!', '.', '(', ')', '[', ']', '{', '}', ',', ';', '?', ':', '&', '|', '^', '~', '@', '$', '\\',
    ];

    private int $at = 0;

    private int $line = 1;

    /** @var list<Token> */
    private array $tokens = [];

    private bool $spaced = false;

    private function __construct(private readonly string $source, private readonly string $path) {}

    /**
     * The tokens of PHP `source`.
     *
     * @return list<Token>
     *
     * @throws SyntaxException a string, comment or heredoc is unterminated, naming `path` and its line
     */
    public static function lex(string $source, string $path): array
    {
        return (new self($source, $path))->run();
    }

    /** Whether the character `c` may start a name: a letter, `_` or any character outside ASCII. */
    public static function nameStart(string $c): bool
    {
        if ($c === '') {
            return false;
        }
        $byte = $c[0];

        return ($byte >= 'a' && $byte <= 'z') || ($byte >= 'A' && $byte <= 'Z') || $byte === '_' || ord($byte) >= 0x80;
    }

    /** Whether the character `c` may continue a name. */
    public static function nameChar(string $c): bool
    {
        return self::nameStart($c) || ($c !== '' && $c[0] >= '0' && $c[0] <= '9');
    }

    /** The character at the current position. */
    private function peek(): string
    {
        return Unicode::charAt($this->source, $this->at);
    }

    /** The character `offset` characters after the current one. */
    private function peekAt(int $offset): string
    {
        $at = $this->at;
        for ($i = 0; $i < $offset && isset($this->source[$at]); $i++) {
            $at += strlen(Unicode::charAt($this->source, $at));
        }

        return Unicode::charAt($this->source, $at);
    }

    /** Whether the rest of the source starts with `text`. */
    private function startsWith(string $text): bool
    {
        return substr($this->source, $this->at, strlen($text)) === $text;
    }

    /** Moves to byte `to`, counting the lines passed. */
    private function advanceTo(int $to): void
    {
        $this->line += substr_count($this->source, "\n", $this->at, max(0, $to - $this->at));
        $this->at = $to;
    }

    private function push(TokenKind $kind, int $start, int $line, ?string $value = null, bool $interpolated = false): void
    {
        $text = substr($this->source, $start, $this->at - $start);
        $this->tokens[] = new Token($kind, $text, $value ?? $text, $line, $start, $this->at, $this->spaced, $interpolated);
        $this->spaced = false;
    }

    /** Skips text outside PHP tags, up to and past the next `<?php` or `<?=`. */
    private function skipHtml(): void
    {
        $found = null;
        for ($index = strpos($this->source, '<?', $this->at); $index !== false; $index = strpos($this->source, '<?', $index + 2)) {
            // `php` and the character after it, which is at most four bytes.
            $after = substr($this->source, $index + 2, 7);
            if (strlen($after) >= 3 && strcasecmp(substr($after, 0, 3), 'php') === 0) {
                $next = Unicode::charAt($after, 3);
                if ($next === '' || Unicode::isWhitespace($next)) {
                    $found = $index + 5;
                    break;
                }
            } elseif (str_starts_with($after, '=')) {
                $found = $index + 3;
                break;
            }
        }
        $this->advanceTo($found ?? strlen($this->source));
        $this->spaced = true;
    }

    /** @return list<Token> */
    private function run(): array
    {
        $this->skipHtml();
        $length = strlen($this->source);
        while ($this->at < $length) {
            $c = $this->peek();
            [$start, $line] = [$this->at, $this->line];
            if (Unicode::isWhitespace($c)) {
                $this->advanceTo($this->at + strlen($c));
                $this->spaced = true;
            } elseif ($this->startsWith('?>')) {
                $this->closingTag($start, $line);
            } elseif ($this->startsWith('#[')) {
                $this->at += 2;
                $this->push(TokenKind::AttributeOpen, $start, $line);
            } elseif ($c === '#' || $this->startsWith('//')) {
                $this->lineComment();
            } elseif ($this->startsWith('/*')) {
                $this->blockComment($start, $line);
            } elseif ($c === '$' && self::nameStart($this->peekAt(1))) {
                $this->at++;
                $this->nameChars();
                $this->push(TokenKind::Variable, $start, $line);
            } elseif (self::nameStart($c) || ($c === '\\' && self::nameStart($this->peekAt(1)))) {
                $this->qualifiedName();
                $this->push(TokenKind::Name, $start, $line);
            } elseif (self::digit($c) || ($c === '.' && self::digit($this->peekAt(1)))) {
                $this->number();
                $this->push(TokenKind::Number, $start, $line);
            } elseif ($c === "'") {
                $value = $this->singleQuoted($start, $line);
                $this->push(TokenKind::String, $start, $line, $value);
            } elseif ($c === '"' || $c === '`') {
                [$value, $interpolated] = $this->doubleQuoted($c, $start, $line);
                $this->push(TokenKind::String, $start, $line, $value, $interpolated);
            } elseif ($this->startsWith('<<<') && $this->heredocLabel() !== null) {
                [$value, $interpolated] = $this->heredoc($line);
                $this->push(TokenKind::String, $start, $line, $value, $interpolated);
            } else {
                $this->at += $this->punctuation($c);
                $this->push(TokenKind::Punct, $start, $line);
            }
        }

        return $this->tokens;
    }

    /** `?>`, which ends a statement as `;` does, with the newline right after it, then the text up to the next tag. */
    private function closingTag(int $start, int $line): void
    {
        $this->at += 2;
        if ($this->startsWith("\n")) {
            $this->advanceTo($this->at + 1);
        } elseif ($this->startsWith("\r\n")) {
            $this->advanceTo($this->at + 2);
        }
        $this->tokens[] = new Token(TokenKind::Punct, '?>', ';', $line, $start, $start + 2, $this->spaced);
        $this->spaced = false;
        $this->skipHtml();
    }

    /** The length of the longest punctuation here, or of the character `c` when none matches. */
    private function punctuation(string $c): int
    {
        foreach (self::PUNCTUATION as $punct) {
            if ($this->startsWith($punct)) {
                return strlen($punct);
            }
        }

        return strlen($c);
    }

    private static function digit(string $c): bool
    {
        return strlen($c) === 1 && $c >= '0' && $c <= '9';
    }

    private static function hexDigit(string $c): bool
    {
        return self::digit($c) || ($c >= 'a' && $c <= 'f') || ($c >= 'A' && $c <= 'F');
    }

    private function nameChars(): void
    {
        while (isset($this->source[$this->at]) && self::nameChar($this->source[$this->at])) {
            $this->at++;
        }
    }

    /** A name and the `\`-separated segments after it. */
    private function qualifiedName(): void
    {
        if ($this->peek() === '\\') {
            $this->at++;
        }
        $this->nameChars();
        while ($this->peek() === '\\' && self::nameStart($this->peekAt(1))) {
            $this->at++;
            $this->nameChars();
        }
    }

    private function number(): void
    {
        $rest = substr($this->source, $this->at, 2);
        if (strlen($rest) > 1 && $rest[0] === '0' && str_contains('xXbBoO', $rest[1])) {
            $this->at += 2;
            while (isset($this->source[$this->at]) && (self::hexDigit($this->source[$this->at]) || $this->source[$this->at] === '_')) {
                $this->at++;
            }

            return;
        }
        $seenDot = false;
        while (isset($this->source[$this->at])) {
            $c = $this->source[$this->at];
            $next = $this->source[$this->at + 1] ?? '';
            if (($c >= '0' && $c <= '9') || $c === '_') {
                $this->at++;
            } elseif ($c === '.' && !$seenDot && self::digit($next)) {
                $seenDot = true;
                $this->at++;
            } elseif (($c === 'e' || $c === 'E') && (self::digit($next) || $next === '-' || $next === '+')) {
                $this->at += 2;
            } else {
                break;
            }
        }
    }

    private function lineComment(): void
    {
        // A line comment ends at the line's end or at a closing tag.
        $newline = strpos($this->source, "\n", $this->at);
        $tag = strpos($this->source, '?>', $this->at);
        $ends = array_filter([$newline, $tag], static fn (int|false $at): bool => $at !== false);
        $this->at = $ends === [] ? strlen($this->source) : min($ends);
        $this->spaced = true;
    }

    private function blockComment(int $start, int $line): void
    {
        $end = strpos($this->source, '*/', $this->at + 2);
        if ($end === false) {
            throw new SyntaxException("{$this->path}:{$line}: unterminated comment");
        }
        $doc = $this->startsWith('/**') && Unicode::isWhitespace(Unicode::charAt($this->source, $this->at + 3));
        $this->advanceTo($end + 2);
        if ($doc) {
            $this->push(TokenKind::DocComment, $start, $line);
        }
        $this->spaced = true;
    }

}
