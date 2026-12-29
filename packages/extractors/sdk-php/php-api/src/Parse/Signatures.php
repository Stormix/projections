<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

use GitHubNext\Projections\PhpApi\CallableSignature;
use GitHubNext\Projections\PhpApi\Doc;
use GitHubNext\Projections\PhpApi\Modifiers;
use GitHubNext\Projections\PhpApi\Parameter;
use GitHubNext\Projections\PhpApi\Visibility;

/** The parser's modifiers, parameters, return types and property hooks: what members and functions declare. */
trait Signatures
{
    /**
     * The hooks a property declares (`{ get => …; set { … } }`), by name in order: `get`, `set`.
     *
     * @return list<string>
     */
    private function hooks(): array
    {
        $found = [];
        $depth = 0;
        $expectsHook = true;
        foreach ($this->group() as $token) {
            if (self::opens($token)) {
                $depth++;
                continue;
            } elseif (self::closes($token)) {
                $depth = max(0, $depth - 1);
                $expectsHook = $depth === 0;
                continue;
            } elseif ($depth > 0) {
                continue;
            }
            if ($token->is(';')) {
                $expectsHook = true;
            } elseif ($expectsHook && ($token->is('get') || $token->is('set'))) {
                $found[] = strtolower($token->text);
                $expectsHook = false;
            } elseif (!($token->is('final') || $token->is('&'))) {
                $expectsHook = false;
            }
        }

        return $found;
    }

    private function memberModifiers(): Modifiers
    {
        $modifiers = new Modifiers();
        while (true) {
            $visibility = Visibility::named($this->peek(0));
            if ($visibility !== null) {
                if (($this->peek(1)?->is('(') ?? false) && ($this->peek(2)?->is('set') ?? false) && ($this->peek(3)?->is(')') ?? false)) {
                    $modifiers->set = $visibility;
                    $this->i += 4;
                    continue;
                }
                $modifiers->visibility = $visibility;
            } elseif ($this->at('static')) {
                $modifiers->static = true;
            } elseif ($this->at('abstract')) {
                $modifiers->abstract = true;
            } elseif ($this->at('final')) {
                $modifiers->final = true;
            } elseif ($this->at('readonly')) {
                $modifiers->readonly = true;
            } elseif ($this->at('var')) {
                $modifiers->visibility = Visibility::Public;
            } else {
                return $modifiers;
            }
            $this->i++;
        }
    }

    /** A function's or method's parameters and return type, from its `(`. */
    private function callable(bool $byReference): CallableSignature
    {
        $parameters = [];
        foreach (self::split($this->group()) as $part) {
            if ($part !== []) {
                $parameters[] = self::parameter($part);
            }
        }
        $returns = $this->eat(':') ? Printer::type($this->until(['{', ';', '=>'])) : null;

        return new CallableSignature($byReference, $parameters, $returns);
    }

    /**
     * One parameter's tokens: attributes, promotion modifiers, type, `&`, `...`, the variable and its default.
     *
     * @param list<Token> $tokens
     */
    private static function parameter(array $tokens): Parameter
    {
        $parser = new self($tokens);
        $attributes = $parser->attributes();
        $modifiers = $parser->memberModifiers();
        $promotion = $modifiers->visibility !== null || $modifiers->readonly || $modifiers->set !== null ? $modifiers : null;
        $typeStart = $parser->i;
        while (($token = $parser->peek(0)) !== null) {
            $next = $parser->peek(1);
            $reference = $token->is('&') && $next !== null && ($next->kind === TokenKind::Variable || $next->is('...'));
            if ($token->kind === TokenKind::Variable || $token->is('...') || $reference) {
                break;
            }
            $parser->i++;
        }
        $writtenType = array_slice($tokens, $typeStart, $parser->i - $typeStart);
        $byReference = $parser->eat('&');
        $variadic = $parser->eat('...');
        $variable = $parser->peek(0);
        if ($variable === null || $variable->kind !== TokenKind::Variable) {
            throw new ParseException($tokens[0]->line, 'a parameter has no name');
        }
        $parser->i++;
        $default = $parser->eat('=') ? Printer::expression(array_slice($tokens, $parser->i)) : null;
        $doc = null;
        for ($index = count($tokens) - 1; $index >= 0 && $doc === null; $index--) {
            $doc = $tokens[$index]->doc;
        }

        return new Parameter(
            $variable->text,
            $variable->line,
            $writtenType === [] ? null : Printer::type($writtenType),
            $default,
            $byReference,
            $variadic,
            $attributes,
            $promotion,
            Doc::read($doc),
        );
    }
}
