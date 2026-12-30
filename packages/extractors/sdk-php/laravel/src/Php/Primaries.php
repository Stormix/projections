<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * Primary expressions: literals, arrays, variables, parenthesized expressions, names (constants, functions, closures,
 * arrow functions and static members), `new` with anonymous classes, and the class a static access names.
 *
 * @internal
 */
trait Primaries
{
    /** @throws Unparsed */
    private function primary(): Expr
    {
        $start = $this->start();
        $this->skipAttributes();
        $token = $this->next();
        if ($token->kind === TokenKind::String) {
            $made = $this->exprFrom(ExprKind::String, $start);
            [$made->value, $made->interpolated] = [$token->value, $token->interpolated];

            return $made;
        } elseif ($token->kind === TokenKind::Number || $token->kind === TokenKind::Variable) {
            $kind = $token->kind === TokenKind::Number ? ExprKind::Number : ExprKind::Variable;
            $made = $this->exprFrom($kind, $start);
            $made->value = $kind === ExprKind::Number ? $token->text : substr($token->text, 1);

            return $made;
        } elseif ($token->kind === TokenKind::Name) {
            return $this->named($token, $start);
        } elseif ($token->is('[')) {
            $items = $this->items(']');
            $made = $this->exprFrom(ExprKind::Array, $start);
            $made->items = $items;

            return $made;
        } elseif ($token->is('(')) {
            $inner = $this->expr(0);
            $this->expect(')');
            // A parenthesized expression keeps its parentheses in its span.
            $made = clone $inner;
            [$made->start, $made->end] = [$start[0], $this->end()];

            return $made;
        } elseif ($token->is('$')) {
            // A variable variable: `$$name` or `${expr}`.
            if ($this->eat('{')) {
                $this->skipBalanced('{');
            } else {
                $this->next();
            }

            return $this->exprFrom(ExprKind::Other, $start);
        }
        throw new Unparsed("unexpected `{$token->text}` on line {$token->line}");
    }

    /**
     * An expression starting with a name: a keyword expression (`new`, `function`, `fn`, `match`, `array(`, `list(`),
     * or a constant or function name.
     *
     * @param array{int, int} $start
     *
     * @throws Unparsed
     */
    private function named(Token $token, array $start): Expr
    {
        $word = strtolower($token->text);
        if ($word === 'new') {
            return $this->newExpression($start);
        } elseif ($word === 'static' && ($this->isWord('function') || $this->isWord('fn'))) {
            return $this->named($this->next(), $start);
        } elseif ($word === 'function' || $word === 'fn') {
            $this->eat('&');
            $function = $word === 'fn' ? $this->arrowFunction($token) : $this->functionRest(null, $token->line);
            $made = $this->exprFrom(ExprKind::Closure, $start);
            $made->function = $function;

            return $made;
        } elseif ($word === 'match' && $this->is('(')) {
            $this->at++;
            $this->skipBalanced('(');
            $this->expect('{');
            $this->skipBalanced('{');

            return $this->exprFrom(ExprKind::Other, $start);
        } elseif ($word === 'array' && $this->is('(')) {
            $this->at++;
            $items = $this->items(')');
            $made = $this->exprFrom(ExprKind::Array, $start);
            $made->items = $items;

            return $made;
        } elseif ($word === 'list' && $this->is('(')) {
            $this->at++;
            $this->skipBalanced('(');

            return $this->exprFrom(ExprKind::Other, $start);
        }
        $made = $this->exprFrom(ExprKind::Name, $start);
        $made->value = $token->text;

        return $made;
    }

    /**
     * An arrow function, from its parameters: its body is one `return` of its expression.
     *
     * @throws Unparsed
     */
    private function arrowFunction(Token $token): FunctionNode
    {
        $params = $this->params();
        if ($this->eat(':')) {
            $this->skipType();
        }
        $this->expect('=>');
        $bodyStart = $this->start();
        $value = $this->expr(self::ASSIGNMENT);
        $return = new Stmt(StmtKind::Return, $value->line, $bodyStart[0], $this->end());
        $return->expr = $value;

        return new FunctionNode(null, $params, [], [$return], true, $token->line);
    }

    /**
     * @param array{int, int} $start
     *
     * @throws Unparsed
     */
    private function newExpression(array $start): Expr
    {
        $this->skipAttributes();
        if ($this->isWord('class')) {
            $line = $this->next()->line;
            $args = $this->is('(') ? $this->args() : [];
            $body = $this->classRest(null, 'class', $line);
            $made = $this->exprFrom(ExprKind::New, $start);
            [$made->args, $made->body] = [$args, $body];

            return $made;
        }
        $classStart = $this->start();
        $token = $this->next();
        if ($token->kind === TokenKind::Name) {
            $class = $this->exprFrom(ExprKind::Name, $classStart);
            $class->value = $token->text;
        } elseif ($token->kind === TokenKind::Variable) {
            $variable = $this->exprFrom(ExprKind::Variable, $classStart);
            $variable->value = substr($token->text, 1);
            // `new $this->class` and `new static::$map['x']` instantiate what the property holds.
            $class = $this->classReference($variable, $classStart);
        } elseif ($token->is('(')) {
            $class = $this->expr(0);
            $this->expect(')');
        } else {
            throw new Unparsed("unexpected `{$token->text}` after new on line {$token->line}");
        }
        $args = $this->is('(') ? $this->args() : [];
        $made = $this->exprFrom(ExprKind::New, $start);
        [$made->class, $made->args] = [$class, $args];

        return $made;
    }

    /**
     * The property and index accesses after a `new $variable`, without calls.
     *
     * @param array{int, int} $start
     *
     * @throws Unparsed
     */
    private function classReference(Expr $expr, array $start): Expr
    {
        while (true) {
            if ($this->is('->') || $this->is('?->')) {
                $nullsafe = $this->next()->text === '?->';
                $name = $this->name();
                $property = $this->exprFrom(ExprKind::Property, $start);
                [$property->receiver, $property->value, $property->nullsafe] = [$expr, $name, $nullsafe];
                $expr = $property;
            } elseif ($this->eat('[')) {
                $index = $this->expr(0);
                $this->expect(']');
                $indexed = $this->exprFrom(ExprKind::Index, $start);
                [$indexed->target, $indexed->index] = [$expr, $index];
                $expr = $indexed;
            } else {
                return $expr;
            }
        }
    }
}
