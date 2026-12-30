<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

/**
 * Writes a run of tokens (a type, a default, a constant's value, an attribute) as normalized text, so reformatting the
 * source (line breaks, spacing) never changes a signature: types without spaces (`?int`, `(A&B)|null`), and expressions
 * spaced as PSR-12 writes them (`['a' => 1, 'b' => self::B]`, `-1`, `new Clock()`).
 */
final class Printer
{
    /** Symbols written without a space on either side. */
    private const array TIGHT = ['::', '->', '?->', '\\'];

    /** Symbols after which the next token follows without a space. */
    private const array OPENING = ['(', '[', '#['];

    /** Symbols written without a space before them. */
    private const array CLOSING = [')', ']', ',', ';'];

    /** Symbols that are unary operators when they start an operand. */
    private const array UNARY = ['-', '+', '!', '~', '@', '&', '...'];

    /** Keywords PSR-12 spaces before a parenthesis: a construct's, not a call's (`fn ($x)`). */
    private const array SPACED_KEYWORDS = ['fn', 'function', 'use', 'match', 'new', 'instanceof', 'and', 'or', 'xor'];

    private function __construct() {}

    /**
     * A type as PHP writes it, without spaces: `?Foo`, `int|string`, `(Countable&Traversable)|null`.
     *
     * @param list<Token> $tokens
     */
    public static function type(array $tokens): string
    {
        return implode('', array_map(static fn (Token $token): string => $token->text, $tokens));
    }

    /**
     * An expression as normalized text.
     *
     * @param list<Token> $tokens
     */
    public static function expression(array $tokens): string
    {
        $written = '';
        $unaryBefore = false;
        foreach ($tokens as $index => $token) {
            $previous = $index > 0 ? $tokens[$index - 1] : null;
            $isUnary = self::unary($previous, $token);
            if ($previous !== null && self::spaced($tokens, $index, $previous, $token, $unaryBefore)) {
                $written .= ' ';
            }
            if ($token->kind === TokenKind::Variable) {
                $written .= '$';
            }
            $written .= $token->text;
            $unaryBefore = $isUnary;
        }

        return $written;
    }

    /**
     * Whether a space goes between `previous` and `token`, the one at `index`: none after a unary operator, an opening
     * bracket or a tight symbol, before a closing one or a tight symbol, before a call's parentheses or an index's
     * brackets, or before a named argument's `:`.
     *
     * @param list<Token> $tokens
     */
    private static function spaced(array $tokens, int $index, Token $previous, Token $token, bool $unaryBefore): bool
    {
        $previousSymbol = $previous->kind === TokenKind::Symbol;
        $symbol = $token->kind === TokenKind::Symbol;
        $afterGroup = in_array($previous->text, [')', ']'], true);

        return !($unaryBefore
            || ($previousSymbol && (in_array($previous->text, self::OPENING, true) || in_array($previous->text, self::TIGHT, true)))
            || ($symbol && (in_array($token->text, self::CLOSING, true) || in_array($token->text, self::TIGHT, true)))
            || ($token->is('(') && ($previous->kind === TokenKind::Name || $previous->kind === TokenKind::Variable) && !self::keywordBeforeParenthesis($previous))
            || ($token->is('(') && $previousSymbol && $afterGroup)
            || ($token->is('[') && !$previousSymbol)
            || ($token->is('[') && $afterGroup)
            || ($token->is(':') && self::namedArgument($tokens, $index)));
    }

    /** Whether `token`, coming after `previous`, is a unary operator: one that starts an operand rather than joining two. */
    private static function unary(?Token $previous, Token $token): bool
    {
        if ($token->kind !== TokenKind::Symbol || !in_array($token->text, self::UNARY, true)) {
            return false;
        } elseif ($previous === null) {
            return true;
        }

        return $previous->kind === TokenKind::Symbol && !in_array($previous->text, [')', ']'], true);
    }

    /**
     * Whether a `:` at `index` names an argument (`message: 'x'`): it follows a name that follows `(` or `,`.
     *
     * @param list<Token> $tokens
     */
    private static function namedArgument(array $tokens, int $index): bool
    {
        return $index >= 1 && $tokens[$index - 1]->kind === TokenKind::Name && ($index === 1 || in_array($tokens[$index - 2]->text, ['(', ','], true));
    }

    /** Whether a `(` after the name `previous` is a construct's rather than a call's. */
    private static function keywordBeforeParenthesis(Token $previous): bool
    {
        foreach (self::SPACED_KEYWORDS as $keyword) {
            if ($previous->is($keyword)) {
                return true;
            }
        }

        return false;
    }
}
