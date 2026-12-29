<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

use GitHubNext\Projections\PhpApi\ClassLike;
use GitHubNext\Projections\PhpApi\Declaration;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\FunctionDeclaration;
use GitHubNext\Projections\PhpApi\Modifiers;
use GitHubNext\Projections\PhpApi\NamespaceConstant;

/** The parser's statements: namespaces, the declarations they hold, and the control structures and expressions around them, skipped. */
trait Statements
{
    /** Control structures whose parenthesized condition comes before their block. */
    private const array CONDITIONED = ['if', 'elseif', 'while', 'for', 'foreach', 'switch', 'catch', 'declare'];

    /** Control structures whose block follows their keyword. */
    private const array UNCONDITIONED = ['else', 'try', 'finally', 'do'];

    /** The keywords that end an alternative-syntax block (`endif;`). */
    private const array ENDINGS = ['endif', 'endwhile', 'endfor', 'endforeach', 'endswitch', 'enddeclare'];

    private function statements(bool $block): void
    {
        while (true) {
            $token = $this->peek(0);
            if ($token === null && $block) {
                throw $this->error('a block is never closed');
            } elseif ($token === null) {
                return;
            } elseif ($token->is('}')) {
                if (!$block) {
                    throw $this->error('unexpected `}`');
                }
                $this->i++;
                return;
            }
            $this->statement();
        }
    }

    private function statement(): void
    {
        $start = $this->i;
        $attributes = $this->attributes();
        $modifiers = new Modifiers();
        while ($this->classModifier($modifiers)) {
        }
        $token = $this->peek(0) ?? throw $this->error('attributes or modifiers declare nothing');
        $next = $this->peek(1);
        $nextIsName = $next !== null && $next->kind === TokenKind::Name;
        $declaresClass = $token->is('class') || $token->is('interface') || $token->is('trait') || ($token->is('enum') && $nextIsName);
        if ($declaresClass && $nextIsName) {
            $this->classLike($start, $attributes, $modifiers);
            return;
        }
        $namedFunction = $nextIsName || (($next?->is('&') ?? false) && $this->peek(2)?->kind === TokenKind::Name);
        if ($token->is('function') && $namedFunction) {
            $this->function($start, $attributes);
        } elseif ($token->is('namespace') && ($nextIsName || ($next?->is('{') ?? false))) {
            $this->namespace();
        } elseif ($token->is('const')) {
            $this->namespaceConstants($start, $attributes);
        } else {
            $this->controlOrExpression();
        }
    }

    private function classModifier(Modifiers $modifiers): bool
    {
        // `readonly` only modifies a class it comes before; `readonly function` is a call to a function so named.
        $applies = function (int $offset): bool {
            $token = $this->peek($offset);
            return $token !== null && ($token->is('class') || $token->is('abstract') || $token->is('final') || $token->is('readonly'));
        };
        if ($this->at('abstract') && $applies(1)) {
            $modifiers->abstract = true;
        } elseif ($this->at('final') && $applies(1)) {
            $modifiers->final = true;
        } elseif ($this->at('readonly') && $applies(1)) {
            $modifiers->readonly = true;
        } else {
            return false;
        }
        $this->i++;

        return true;
    }

    private function namespace(): void
    {
        $this->i++;
        $name = $this->peek(0)?->kind === TokenKind::Name ? ltrim($this->name()->text, '\\') : '';
        if ($this->eat(';')) {
            $this->namespace = $name;
            return;
        }
        $this->expect('{');
        $this->namespace = $name;
        $this->statements(true);
        $this->namespace = '';
    }

    private function atAny(array $keywords): bool
    {
        foreach ($keywords as $keyword) {
            if ($this->at($keyword)) {
                return true;
            }
        }

        return false;
    }

    private function controlOrExpression(): void
    {
        if ($this->atAny(self::CONDITIONED)) {
            $this->i++;
            if ($this->at('(')) {
                $this->group();
            }
            $this->body();
            return;
        } elseif ($this->atAny(self::UNCONDITIONED)) {
            $this->i++;
            $this->body();
            return;
        } elseif ($this->eat('{')) {
            $this->statements(true);
            return;
        } elseif ($this->atAny(self::ENDINGS)) {
            $this->i++;
            $this->eat(';');
            return;
        }
        $next = $this->peek(1);
        $label = $this->at('case') || ($this->at('default') && $next !== null && ($next->is(':') || $next->is(';')));
        if ($label) {
            $this->i++;
            $this->label();
            return;
        }
        // Anything else is an expression or a statement this extractor doesn't read (`use`, `return`, `echo`).
        $this->until([';', '}']);
        $this->eat(';');
    }

    /**
     * The rest of a `switch`'s `case` or `default` label, past its `:` (or `;`): the statements after it are read on
     * their own. A ternary's `:` in the case's value doesn't end it.
     */
    private function label(): void
    {
        $ternaries = 0;
        while (true) {
            $this->until([':', ';', '?']);
            $ends = $this->at(';') || ($this->at(':') && $ternaries === 0);
            if ($this->at('?')) {
                $ternaries++;
            } elseif (!$ends) {
                $ternaries--;
            }
            $this->i++;
            if ($ends) {
                return;
            }
        }
    }

    /**
     * A control structure's body: a block read as statements, the `:` of the alternative syntax, or nothing (a single
     * statement follows and is read on its own).
     */
    private function body(): void
    {
        if ($this->eat('{')) {
            $this->statements(true);
            return;
        }
        $this->eat(':');
        $this->eat(';');
    }

    /** @param list<string> $attributes */
    private function declared(int $start, Token $name, array $attributes): Declared
    {
        return new Declared($name->text, $name->line, $this->doc($start), $attributes);
    }

    private function push(ClassLike|FunctionDeclaration|NamespaceConstant $item): void
    {
        $this->found[] = new Declaration($this->namespace, $item);
    }

    /** @param list<string> $attributes */
    private function function(int $start, array $attributes): void
    {
        $this->i++;
        $byReference = $this->eat('&');
        $name = $this->name();
        $declared = $this->declared($start, $name, $attributes);
        $callable = $this->callable($byReference);
        if ($this->at('{')) {
            $this->group();
        } else {
            $this->expect(';');
        }
        $this->push(new FunctionDeclaration($declared, $callable));
    }

    /** @param list<string> $attributes */
    private function namespaceConstants(int $start, array $attributes): void
    {
        $this->i++;
        $line = $this->line();
        foreach (self::split($this->until([';'])) as $part) {
            $at = self::position($part, '=') ?? throw new ParseException($line, 'a constant has no value');
            if ($at !== 1) {
                throw new ParseException($line, 'a constant has no name');
            }
            $declared = $this->declared($start, $part[0], $attributes);
            $this->push(new NamespaceConstant($declared, Printer::expression(array_slice($part, $at + 1))));
        }
        $this->expect(';');
    }

    /**
     * Where the first token that is `text` is in `tokens`.
     *
     * @param list<Token> $tokens
     */
    private static function position(array $tokens, string $text): ?int
    {
        foreach ($tokens as $index => $token) {
            if ($token->is($text)) {
                return $index;
            }
        }

        return null;
    }
}
