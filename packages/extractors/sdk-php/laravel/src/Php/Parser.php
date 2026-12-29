<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;

/**
 * PHP statements and expressions, read from `Lexer`'s tokens without running PHP.
 *
 * The reader knows PHP's statements (namespaces, imports, classes and their members, functions, control flow) and its
 * expressions with their precedence: literals, arrays, variables, names, calls (functions, methods, static methods,
 * `new`, anonymous classes), closures and arrow functions, property and constant access, and unary, binary, ternary and
 * assignment operators. It evaluates nothing. Each node keeps its line and byte span, so a reader can quote what it
 * didn't interpret. A statement it can't read becomes `StmtKind::Unparsed`, spanning to the statement's end, rather
 * than failing the file; only a token the lexer can't read is an error.
 *
 * @internal
 */
final class Parser
{
    use Statements;
    use ControlFlow;
    use Declarations;
    use Expressions;
    use Primaries;

    private const int ASSIGNMENT = 4;

    private const int TERNARY = 5;

    /** What unary operators (`!`, `-`, casts) bind their operand at. */
    private const int UNARY = 18;

    /** What `include`, `require`, `print`, `yield` and `throw` take: everything up to an assignment. */
    private const int LANGUAGE_CONSTRUCT = self::ASSIGNMENT;

    private const array ASSIGNMENTS = ['=', '+=', '-=', '*=', '/=', '.=', '%=', '**=', '??=', '&=', '|=', '^=', '<<=', '>>='];

    private const array CASTS = ['int', 'integer', 'bool', 'boolean', 'float', 'double', 'string', 'array', 'object', 'unset'];

    private const array MODIFIERS = ['public', 'protected', 'private', 'static', 'abstract', 'final', 'readonly', 'var'];

    /**
     * How deeply statements and expressions may nest before the reader stops: past it, the statement is
     * `StmtKind::Unparsed`, rather than the reader exhausting its stack on a pathological file.
     */
    private const int MAX_NESTING = 128;

    /**
     * What the reader says of a file that ends where a control structure's body should start (`if ($ready)` and nothing
     * after it): the file, the construct, and the line it is on.
     */
    private const string ENDS_BEFORE_BODY = '%s ends before the body of the `%s` on line %d';

    /** Why a statement nested past `MAX_NESTING` is unparsed. */
    private const string TOO_DEEP = 'nested too deeply to read';

    private int $at = 0;

    /** How many statements and expressions the one being read is nested in, which `MAX_NESTING` bounds. */
    private int $depth = 0;

    /** @param list<Token> $tokens */
    private function __construct(private readonly array $tokens, private readonly string $source, private readonly string $path) {}

    /**
     * The statements of PHP `source`.
     *
     * @return list<Stmt>
     *
     * @throws SyntaxException source the lexer can't read (an unterminated string, comment or heredoc), naming `path`
     *     and its line
     * @throws ExtractorFailedException source that ends where a control structure's body should start, naming `path`,
     *     the construct and its line
     */
    public static function parse(string $source, string $path): array
    {
        // Doc comments document; nothing here reads them.
        $tokens = array_values(array_filter(Lexer::lex($source, $path), static fn (Token $token): bool => $token->kind !== TokenKind::DocComment));

        return (new self($tokens, $source, $path))->statementsUntil(null);
    }

    /** A qualified name's last segment: `Route` for `Illuminate\Support\Facades\Route`. */
    public static function lastSegment(string $name): string
    {
        $at = strrpos($name, '\\');

        return $at === false ? $name : substr($name, $at + 1);
    }

    /**
     * A binary operator's precedence, higher binding tighter, after PHP's, and whether it is right-associative.
     *
     * @return array{int, bool}|null
     */
    private static function binary(Token $token): ?array
    {
        if ($token->kind === TokenKind::Name) {
            return match (strtolower($token->text)) {
                'or' => [1, false],
                'xor' => [2, false],
                'and' => [3, false],
                'instanceof' => [19, false],
                default => null,
            };
        } elseif ($token->kind !== TokenKind::Punct) {
            return null;
        }

        return match ($token->text) {
            '??' => [6, true],
            '||' => [7, false],
            '&&' => [8, false],
            '|' => [9, false],
            '^' => [10, false],
            '&' => [11, false],
            '==', '!=', '===', '!==', '<>', '<=>' => [12, false],
            '<', '<=', '>', '>=' => [13, false],
            '.' => [14, false],
            '<<', '>>' => [15, false],
            '+', '-' => [16, false],
            '*', '/', '%' => [17, false],
            '**' => [20, true],
            default => null,
        };
    }

    private function peek(): ?Token
    {
        return $this->tokens[$this->at] ?? null;
    }

    private function peekAt(int $offset): ?Token
    {
        return $this->tokens[$this->at + $offset] ?? null;
    }

    private function is(string $punct): bool
    {
        return $this->peek()?->is($punct) ?? false;
    }

    private function isWord(string $word): bool
    {
        return $this->peek()?->isWord($word) ?? false;
    }

    /** Whether the next token ends a statement: `;`, `?>` or the end of the file. */
    private function atEndOfStatement(): bool
    {
        $token = $this->peek();

        return $token === null || $token->is(';') || $token->is('?>');
    }

    /** @throws Unparsed at the end of the file */
    private function next(): Token
    {
        $token = $this->peek() ?? throw new Unparsed('unexpected end of file');
        $this->at++;

        return $token;
    }

    private function eat(string $punct): bool
    {
        $found = $this->is($punct);
        if ($found) {
            $this->at++;
        }

        return $found;
    }

    private function eatWord(string $word): bool
    {
        $found = $this->isWord($word);
        if ($found) {
            $this->at++;
        }

        return $found;
    }

    /** @throws Unparsed the next token isn't `punct` */
    private function expect(string $punct): void
    {
        if ($this->eat($punct)) {
            return;
        }
        $token = $this->peek();
        throw new Unparsed($token === null ? "expected `{$punct}` before the end of the file" : "expected `{$punct}`, found `{$token->text}` on line {$token->line}");
    }

    /** @throws Unparsed the statement goes on */
    private function endOfStatement(): void
    {
        if ($this->eat(';') || $this->eat('?>') || $this->peek() === null || $this->is('}')) {
            return;
        }
        $this->expect(';');
    }

    /**
     * Where the next token starts, and its line; past the last, the end of the source and the last token's line.
     *
     * @return array{int, int}
     */
    private function start(): array
    {
        $token = $this->peek();
        if ($token === null) {
            $last = $this->tokens[array_key_last($this->tokens) ?? -1] ?? null;

            return [strlen($this->source), $last === null ? 1 : $last->line];
        }

        return [$token->start, $token->line];
    }

    /** Where the last token read ends. */
    private function end(): int
    {
        if ($this->at === 0) {
            return 0;
        }
        $index = $this->at - 1;
        $token = $this->tokens[$index] ?? null;
        if ($token === null) {
            // Where the Rust reader indexed past its tokens.
            throw new \OutOfBoundsException('index out of bounds: the len is ' . count($this->tokens) . " but the index is {$index}");
        }

        return $token->end;
    }

    /** @param array{int, int} $start */
    private function exprFrom(ExprKind $kind, array $start): Expr
    {
        return new Expr($kind, $start[1], $start[0], max($this->end(), $start[0]));
    }

    /** @throws Unparsed the next token isn't a name */
    private function name(): string
    {
        $token = $this->next();
        if ($token->kind === TokenKind::Name) {
            return $token->text;
        }
        throw new Unparsed("expected a name, found `{$token->text}` on line {$token->line}");
    }

    /**
     * Skips tokens to just past the bracket matching the one just read.
     *
     * @throws Unparsed it isn't closed, or is closed by another bracket
     */
    private function skipBalanced(string $open): void
    {
        $close = match ($open) {
            '(' => ')',
            '[', '#[' => ']',
            default => '}',
        };
        $depth = 1;
        while ($depth > 0) {
            $token = $this->next();
            if ($token->is('(') || $token->is('[') || $token->is('{') || $token->kind === TokenKind::AttributeOpen) {
                $depth++;
            } elseif ($token->is(')') || $token->is(']') || $token->is('}')) {
                $depth--;
                if ($depth === 0 && !$token->is($close)) {
                    throw new Unparsed("`{$open}` closed by `{$token->text}` on line {$token->line}");
                }
            }
        }
    }

    /** @throws Unparsed an attribute isn't closed */
    private function skipAttributes(): void
    {
        while (($token = $this->peek()) !== null && ($token->kind === TokenKind::AttributeOpen || $token->kind === TokenKind::DocComment)) {
            $this->at++;
            if ($token->kind === TokenKind::AttributeOpen) {
                $this->skipBalanced('#[');
            }
        }
    }

    /** Skips a type, up to the token that follows it (a variable, `{`, `=>`, `;`, `=`, `,` or `)`), returning it as written. */
    private function skipType(): ?string
    {
        $start = $this->start()[0];
        $any = false;
        while (($token = $this->peek()) !== null) {
            $part = $token->kind === TokenKind::Name || $token->is('?') || $token->is('|') || $token->is('(') || ($token->is(')') && $any);
            $next = $this->peekAt(1);
            $intersection = $token->is('&') && $next !== null && ($next->kind === TokenKind::Name || $next->is('('));
            if (!($part || $intersection)) {
                break;
            }
            // A `)` ends a parameter list rather than a DNF type unless one opened.
            if ($token->is(')') && !str_contains(substr($this->source, $start, $token->start - $start), '(')) {
                break;
            }
            $any = true;
            $this->at++;
        }

        return $any ? substr($this->source, $start, $this->end() - $start) : null;
    }
}
