<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

use GitHubNext\Projections\Laravel\Unicode;

/**
 * SQL tokens, without comments and whitespace, and reading names, parenthesized lists and statements from them.
 *
 * @internal
 */
final class Sql
{
    private function __construct() {}

    /**
     * SQL tokens, without comments and whitespace.
     *
     * @return list<SqlToken>
     */
    public static function tokenize(string $source): array
    {
        $tokens = [];
        $length = strlen($source);
        $at = 0;
        $line = 1;
        while ($at < $length) {
            $c = Unicode::charAt($source, $at);
            $next = Unicode::charAt($source, $at + strlen($c));
            $startLine = $line;
            if ($c === "\n") {
                $line++;
                $at++;
            } elseif (Unicode::isWhitespace($c)) {
                $at += strlen($c);
            } elseif (($c === '-' && $next === '-') || $c === '#') {
                $end = strpos($source, "\n", $at);
                $at = $end === false ? $length : $end;
            } elseif ($c === '/' && $next === '*') {
                $end = strpos($source, '*/', $at + 2);
                $line += substr_count($source, "\n", $at + 2, ($end === false ? $length : $end) - $at - 2);
                $at = $end === false ? $length : $end + 2;
            } elseif ($c === "'" || $c === '`' || $c === '"') {
                [$text, $at, $line] = self::quoted($source, $at, $line, $c);
                $tokens[] = new SqlToken($c === "'" ? SqlKind::String : SqlKind::Quoted, $text, $startLine);
            } elseif (self::digit($c) || ($c === '-' && self::digit($next))) {
                $start = $at;
                $at++;
                while ($at < $length && (self::digit($source[$at]) || $source[$at] === '.')) {
                    $at++;
                }
                $tokens[] = new SqlToken(SqlKind::Number, substr($source, $start, $at - $start), $line);
            } elseif (self::wordChar($c)) {
                $start = $at;
                while ($at < $length && self::wordChar($word = Unicode::charAt($source, $at))) {
                    $at += strlen($word);
                }
                $tokens[] = new SqlToken(SqlKind::Word, substr($source, $start, $at - $start), $line);
            } elseif ($c === ':' && $next === ':') {
                $at += 2;
                $tokens[] = new SqlToken(SqlKind::Punct, '::', $line);
            } else {
                $at += strlen($c);
                $tokens[] = new SqlToken(SqlKind::Punct, $c, $line);
            }
        }

        return $tokens;
    }

    /**
     * A quoted string or name from its opening `quote` at `at`: its contents, where it ends, and the line it ends on.
     * A `''` (or the quote doubled) is the quote; in a string, `\` escapes the character after it.
     *
     * @return array{string, int, int}
     */
    private static function quoted(string $source, int $at, int $line, string $quote): array
    {
        $length = strlen($source);
        $text = '';
        $at++;
        while ($at < $length) {
            $d = $source[$at];
            if ($d === '\\' && $quote === "'") {
                $escaped = Unicode::charAt($source, $at + 1);
                $text .= $escaped;
                $at += 1 + max(1, strlen($escaped));
                continue;
            } elseif ($d === $quote) {
                if (($source[$at + 1] ?? '') === $quote) {
                    $text .= $quote;
                    $at += 2;
                    continue;
                }
                $at++;
                break;
            } elseif ($d === "\n") {
                $line++;
            }
            $text .= $d;
            $at++;
        }

        return [$text, $at, $line];
    }

    private static function digit(string $c): bool
    {
        return strlen($c) === 1 && $c >= '0' && $c <= '9';
    }

    /** Whether the character `c` is part of a word: a letter, a number, `_` or `$`. */
    private static function wordChar(string $c): bool
    {
        return $c === '_' || $c === '$' || Unicode::isAlphanumeric($c);
    }

    /**
     * Splits tokens into statements at semicolons.
     *
     * @param list<SqlToken> $tokens
     *
     * @return list<list<SqlToken>>
     */
    public static function statements(array $tokens): array
    {
        $statements = [];
        $current = [];
        foreach ($tokens as $token) {
            if ($token->punct(';')) {
                if ($current !== []) {
                    $statements[] = $current;
                    $current = [];
                }
            } else {
                $current[] = $token;
            }
        }
        if ($current !== []) {
            $statements[] = $current;
        }

        return $statements;
    }

    /**
     * A name, possibly qualified: `users`, `public.users`, `` `app`.`users` ``. A database's name before a schema's is
     * left out. `at` moves past it.
     *
     * @param list<SqlToken> $tokens
     */
    public static function object(array $tokens, int &$at): ?SqlObject
    {
        $name = ($tokens[$at] ?? null)?->name();
        if ($name === null) {
            return null;
        }
        $schema = null;
        $at++;
        while (($tokens[$at] ?? null)?->punct('.') ?? false) {
            $next = ($tokens[$at + 1] ?? null)?->name();
            if ($next === null) {
                return null;
            }
            [$schema, $name] = [$name, $next];
            $at += 2;
        }

        return new SqlObject($schema, $name);
    }

    /**
     * The tokens inside the parentheses that open at `at`, split at top-level commas; `at` moves past them.
     *
     * @param list<SqlToken> $tokens
     *
     * @return list<list<SqlToken>>|null
     */
    public static function group(array $tokens, int &$at): ?array
    {
        if (!(($tokens[$at] ?? null)?->punct('(') ?? false)) {
            return null;
        }
        $depth = 0;
        $items = [[]];
        while (($token = $tokens[$at] ?? null) !== null) {
            $at++;
            if ($token->punct('(')) {
                $depth++;
                if ($depth === 1) {
                    continue;
                }
            } elseif ($token->punct(')')) {
                $depth--;
                if ($depth === 0) {
                    return array_values(array_filter($items, static fn (array $item): bool => $item !== []));
                }
            } elseif ($token->punct(',') && $depth === 1) {
                $items[] = [];
                continue;
            }
            $items[array_key_last($items)][] = $token;
        }

        return null;
    }

    /**
     * The names of a column list: `(id)`, `` (`team_id`, `user_id`) ``, ignoring lengths and orders.
     *
     * @param list<SqlToken> $tokens
     *
     * @return list<string>|null
     */
    public static function names(array $tokens, int &$at): ?array
    {
        $items = self::group($tokens, $at);
        if ($items === null) {
            return null;
        }
        $names = [];
        foreach ($items as $item) {
            $name = $item[0]->name();
            if ($name !== null) {
                $names[] = $name;
            }
        }

        return $names;
    }
}
