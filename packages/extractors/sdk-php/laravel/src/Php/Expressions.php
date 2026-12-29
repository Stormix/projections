<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * Expressions by precedence: binary, ternary and assignment operators, prefix operators and casts; what follows an
 * expression (calls, property and static access, indexing) with argument and array item lists; and primary
 * expressions (literals, arrays, variables, names, closures, `new` and class references).
 *
 * @internal
 */
trait Expressions
{
    /** @throws Unparsed */
    private function expr(int $minimum): Expr
    {
        $start = $this->start();
        $left = $this->unary();
        while (($token = $this->peek()) !== null) {
            if ($token->is('?') && $minimum <= self::TERNARY) {
                $this->at++;
                $then = null;
                if (!$this->eat(':')) {
                    $then = $this->expr(self::ASSIGNMENT);
                    $this->expect(':');
                }
                $otherwise = $this->expr(self::TERNARY + 1);
                $ternary = $this->exprFrom(ExprKind::Ternary, $start);
                [$ternary->condition, $ternary->then, $ternary->otherwise] = [$left, $then, $otherwise];
                $left = $ternary;
                continue;
            }
            if ($token->kind === TokenKind::Punct && in_array($token->text, self::ASSIGNMENTS, true) && $minimum <= self::ASSIGNMENT) {
                $this->at++;
                $this->eat('&');
                $value = $this->expr(self::ASSIGNMENT);
                $assign = $this->exprFrom(ExprKind::Assign, $start);
                [$assign->op, $assign->left, $assign->right] = [$token->text, $left, $value];
                $left = $assign;
                continue;
            }
            $binary = self::binary($token);
            if ($binary === null || $binary[0] < $minimum) {
                break;
            }
            [$precedence, $right] = $binary;
            $this->at++;
            $operand = $this->expr($right ? $precedence : $precedence + 1);
            $made = $this->exprFrom(ExprKind::Binary, $start);
            [$made->op, $made->left, $made->right] = [strtolower($token->text), $left, $operand];
            $left = $made;
        }

        return $left;
    }

    /** @throws Unparsed */
    private function unary(): Expr
    {
        if ($this->depth >= self::MAX_NESTING) {
            throw new Unparsed(self::TOO_DEEP);
        }
        $this->depth++;
        try {
            return $this->unaryInner();
        } finally {
            $this->depth--;
        }
    }

    /** @throws Unparsed */
    private function unaryInner(): Expr
    {
        $start = $this->start();
        $token = $this->peek() ?? throw new Unparsed('unexpected end of file');
        $op = null;
        $cast = $this->peekAt(1);
        if ($token->kind === TokenKind::Punct && in_array($token->text, ['!', '-', '+', '~', '@', '&', '++', '--'], true)) {
            $op = [$token->text, self::UNARY];
        } elseif ($token->is('(') && $cast !== null && $this->isCast($cast) && ($this->peekAt(2)?->is(')') ?? false)) {
            $op = ['(' . strtolower($cast->text) . ')', self::UNARY];
            $this->at += 2;
        } else {
            foreach (['include', 'include_once', 'require', 'require_once', 'print', 'yield', 'throw', 'clone'] as $word) {
                if ($token->isWord($word)) {
                    $op = [strtolower($token->text), $token->isWord('clone') ? self::UNARY : self::LANGUAGE_CONSTRUCT];
                    break;
                }
            }
        }
        if ($op === null) {
            return $this->postfix($this->primary(), $start);
        }
        [$op, $precedence] = $op;
        $this->at++;
        if ($op === 'yield' && ($this->atEndOfStatement() || $this->is(')') || $this->is(','))) {
            return $this->exprFrom(ExprKind::Other, $start);
        } elseif ($op === 'yield') {
            $this->eatWord('from');
        }
        $operand = $this->expr($precedence);
        if ($op === 'yield' && $this->eat('=>')) {
            // `yield $key => $value`.
            $operand = $this->expr($precedence);
        }
        $unary = $this->exprFrom(ExprKind::Unary, $start);
        [$unary->op, $unary->operand] = [$op, $operand];

        return $unary;
    }

    private function isCast(Token $token): bool
    {
        foreach (self::CASTS as $cast) {
            if ($token->isWord($cast)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param array{int, int} $start
     *
     * @throws Unparsed
     */
    private function postfix(Expr $expr, array $start): Expr
    {
        while (true) {
            if ($this->is('->') || $this->is('?->')) {
                $nullsafe = $this->next()->text === '?->';
                $member = $this->next();
                if ($member->kind === TokenKind::Name || $member->kind === TokenKind::Variable) {
                    $name = $member->text;
                } elseif ($member->is('{')) {
                    $this->skipBalanced('{');
                    $name = '{…}';
                } else {
                    throw new Unparsed("unexpected `{$member->text}` after -> on line {$member->line}");
                }
                if ($this->is('(')) {
                    $args = $this->args();
                    $call = $this->exprFrom(ExprKind::Call, $start);
                    $call->callee = new Callee(CalleeKind::Method, $name, receiver: $expr, nullsafe: $nullsafe);
                    $call->args = $args;
                    $expr = $call;
                } else {
                    $property = $this->exprFrom(ExprKind::Property, $start);
                    [$property->receiver, $property->value, $property->nullsafe] = [$expr, $name, $nullsafe];
                    $expr = $property;
                }
            } elseif ($this->eat('::')) {
                $expr = $this->staticMember($expr, $start);
            } elseif ($this->is('(')) {
                $args = $this->args();
                $callee = $expr->kind === ExprKind::Name ? new Callee(CalleeKind::Function, $expr->value) : new Callee(CalleeKind::Dynamic, expr: $expr);
                $call = $this->exprFrom(ExprKind::Call, $start);
                [$call->callee, $call->args] = [$callee, $args];
                $expr = $call;
            } elseif ($this->eat('[')) {
                $index = $this->is(']') ? null : $this->expr(0);
                $this->expect(']');
                $indexed = $this->exprFrom(ExprKind::Index, $start);
                [$indexed->target, $indexed->index] = [$expr, $index];
                $expr = $indexed;
            } elseif ($this->is('{') && $expr->kind === ExprKind::Variable && !($this->peek()?->spaced ?? false)) {
                // `$string{0}`, removed in PHP 8 but still in old sources.
                $this->at++;
                $this->skipBalanced('{');
                $expr = $this->exprFrom(ExprKind::Other, $start);
            } elseif ($this->is('++') || $this->is('--')) {
                $this->at++;
                $expr = $this->exprFrom(ExprKind::Other, $start);
            } else {
                return $expr;
            }
        }
    }

    /**
     * What follows `::`: a static property, a static call, a class constant, or `{…}`.
     *
     * @param array{int, int} $start
     *
     * @throws Unparsed
     */
    private function staticMember(Expr $class, array $start): Expr
    {
        $member = $this->next();
        if ($member->kind === TokenKind::Variable) {
            $made = $this->exprFrom(ExprKind::StaticProperty, $start);
            [$made->class, $made->value] = [$class, substr($member->text, 1)];
        } elseif ($member->kind === TokenKind::Name && $this->is('(')) {
            $args = $this->args();
            $made = $this->exprFrom(ExprKind::Call, $start);
            $made->callee = new Callee(CalleeKind::Static, $member->text, class: $class);
            $made->args = $args;
        } elseif ($member->kind === TokenKind::Name) {
            $made = $this->exprFrom(ExprKind::ClassConstant, $start);
            [$made->class, $made->value] = [$class, $member->text];
        } elseif ($member->is('{')) {
            $this->skipBalanced('{');
            $made = $this->exprFrom(ExprKind::Other, $start);
        } else {
            throw new Unparsed("unexpected `{$member->text}` after :: on line {$member->line}");
        }

        return $made;
    }

    /**
     * @return list<Arg>
     *
     * @throws Unparsed
     */
    private function args(): array
    {
        $this->expect('(');
        $args = [];
        while (!$this->eat(')')) {
            $start = $this->start();
            if ($this->is('...') && ($this->peekAt(1)?->is(')') ?? false)) {
                // A first-class callable: `strlen(...)`.
                $this->at++;
                $args[] = new Arg(null, $this->exprFrom(ExprKind::Other, $start), false);
                continue;
            }
            $spread = $this->eat('...');
            $name = null;
            if ($this->peek()?->kind === TokenKind::Name && ($this->peekAt(1)?->is(':') ?? false)) {
                $name = $this->next()->text;
                $this->at++;
            }
            $args[] = new Arg($name, $this->expr(0), $spread);
            if (!$this->eat(',')) {
                $this->expect(')');
                break;
            }
        }

        return $args;
    }

    /**
     * @return list<Item>
     *
     * @throws Unparsed
     */
    private function items(string $close): array
    {
        $items = [];
        while (!$this->eat($close)) {
            if ($this->eat(',')) {
                // A skipped element of a destructuring: `[, $second]`.
                continue;
            }
            $spread = $this->eat('...');
            $first = $this->expr(0);
            $items[] = $this->eat('=>') ? new Item($first, $this->expr(0), $spread) : new Item(null, $first, $spread);
            if (!$this->eat(',')) {
                $this->expect($close);
                break;
            }
        }

        return $items;
    }

}
