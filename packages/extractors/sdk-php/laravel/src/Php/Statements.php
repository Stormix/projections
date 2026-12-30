<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;

/**
 * Statements: reading them until a close, recovering from one it can't read, which statement a keyword starts, and
 * the bodies a statement takes; `ControlFlow` reads `if`, loops, `switch` and `try`.
 *
 * @internal
 */
trait Statements
{
    /** @return list<Stmt> */
    private function statementsUntil(?string $close): array
    {
        $statements = [];
        while (true) {
            while ($this->peek()?->kind === TokenKind::DocComment || $this->eat(';') || $this->eat('?>')) {
                if ($this->peek()?->kind === TokenKind::DocComment) {
                    $this->at++;
                }
            }
            $token = $this->peek();
            if ($token === null || ($close !== null && $token->is($close))) {
                break;
            }
            $statements[] = $this->statement();
        }

        return $statements;
    }

    /** One statement; one the reader can't read is `StmtKind::Unparsed`, ending at the statement's end. */
    private function statement(): Stmt
    {
        [$start, $line] = $this->start();
        $at = $this->at;
        $this->depth++;
        try {
            $read = $this->depth > self::MAX_NESTING ? throw new Unparsed(self::TOO_DEEP) : $this->statementKind();
        } catch (Unparsed $reason) {
            $this->at = $at;
            $this->recover();
            $read = new Stmt(StmtKind::Unparsed, 0, 0, 0);
            $read->reason = $reason->getMessage();
        } finally {
            $this->depth--;
        }
        if ($this->at === $at) {
            // Never stall on a token nothing reads.
            $this->at++;
        }
        $read->line = $line;
        $read->start = $start;
        $read->end = max($this->end(), $start);

        return $read;
    }

    /**
     * Skips to just past the end of the statement starting here: a `;` outside brackets, or the `}` closing a block
     * that isn't followed by more of an expression.
     */
    private function recover(): void
    {
        $depth = 0;
        while (($token = $this->peek()) !== null) {
            if ($depth === 0 && $token->is('}')) {
                return;
            }
            $this->at++;
            if ($token->is('(') || $token->is('[') || $token->is('{') || $token->kind === TokenKind::AttributeOpen) {
                $depth++;
            } elseif ($token->is(')') || $token->is(']') || $token->is('}')) {
                $depth = max(0, $depth - 1);
                $next = $this->peek();
                $continues = $next !== null && ($next->is(')') || $next->is(',') || $next->is('->') || $next->is('?->') || $next->is(';') || $next->is('('));
                if ($depth === 0 && $token->is('}') && !$continues) {
                    return;
                }
            } elseif ($depth === 0 && ($token->is(';') || $token->is('?>'))) {
                return;
            }
        }
    }

    /**
     * The body of the control structure `construct`, whose keyword is on `line`: a block, or one statement.
     *
     * @return list<Stmt>
     *
     * @throws Unparsed
     * @throws ExtractorFailedException the file ends where the body should start
     */
    private function body(string $construct, int $line): array
    {
        if ($this->peek() === null) {
            throw Extractor::fail(sprintf(self::ENDS_BEFORE_BODY, $this->path, $construct, $line));
        } elseif ($this->eat('{')) {
            $body = $this->statementsUntil('}');
            $this->expect('}');

            return $body;
        }
        $statement = $this->statement();

        return $statement->kind === StmtKind::Block ? $statement->body ?? [] : [$statement];
    }

    /**
     * The body of the control structure `construct`, whose keyword is on `line`, in braces, as one statement, or in the
     * alternative syntax (`: … endif;`).
     *
     * @param list<string> $ends
     *
     * @return list<Stmt>
     *
     * @throws Unparsed
     * @throws ExtractorFailedException the file ends where the body should start
     */
    private function controlBody(array $ends, string $construct, int $line): array
    {
        if (!$this->eat(':')) {
            return $this->body($construct, $line);
        }
        $body = [];
        while (true) {
            if ($this->peek() === null) {
                throw new Unparsed('unterminated alternative syntax');
            }
            foreach ($ends as $end) {
                if ($this->isWord($end)) {
                    return $body;
                }
            }
            $body[] = $this->statement();
        }
    }

    /** @throws Unparsed */
    private function parenthesized(): Expr
    {
        $this->expect('(');
        $expr = $this->expr(0);
        $this->expect(')');

        return $expr;
    }

    /** @throws Unparsed */
    private function statementKind(): Stmt
    {
        $this->skipAttributes();
        $token = $this->peek() ?? throw new Unparsed('unexpected end of file');
        if ($token->is('{')) {
            $this->at++;
            $body = $this->statementsUntil('}');
            $this->expect('}');

            return $this->made(StmtKind::Block, ['body' => $body]);
        } elseif ($token->kind !== TokenKind::Name) {
            return $this->expressionStatement();
        }
        $word = strtolower($token->text);
        $next = $this->peekAt(1);
        $followed = static fn (string $punct): bool => $next?->is($punct) ?? false;
        // A keyword used as a name (`Route::if`) is a static call's class or method, never a statement keyword.
        if ($followed('::') || $followed('->')) {
            return $this->expressionStatement();
        } elseif ($followed(':') && !in_array($word, ['else', 'default', 'case'], true)) {
            // A `goto` label.
            $this->at += 2;

            return $this->made(StmtKind::Other);
        }

        return match (true) {
            $word === 'if' => $this->ifStatement(),
            in_array($word, ['foreach', 'for', 'while', 'switch'], true) => $this->loopStatement($word),
            $word === 'do' => $this->doStatement(),
            $word === 'try' => $this->tryStatement(),
            $word === 'return' => $this->returnStatement(),
            $word === 'namespace' && !$followed('\\') => $this->namespaceStatement(),
            $word === 'use' => $this->useStatement(),
            in_array($word, ['abstract', 'final', 'readonly', 'class', 'interface', 'trait', 'enum'], true)
                && ($word !== 'enum' || $next?->kind === TokenKind::Name) => $this->classStatement(),
            $word === 'function' && ($next?->kind === TokenKind::Name || ($next?->is('&') ?? false)) => $this->functionStatement($token),
            in_array($word, ['declare', 'echo', 'print', 'global', 'unset', 'break', 'continue', 'goto', 'const'], true) => $this->otherStatement(),
            $word === 'static' && $next?->kind === TokenKind::Variable => $this->otherStatement(),
            default => $this->expressionStatement(),
        };
    }

    /**
     * A statement of `kind` with `parts` (its properties' values); its place is set once it's read.
     *
     * @param array<string, mixed> $parts
     */
    private function made(StmtKind $kind, array $parts = []): Stmt
    {
        $statement = new Stmt($kind, 0, 0, 0);
        foreach ($parts as $name => $value) {
            $statement->{$name} = $value;
        }

        return $statement;
    }

    /** @throws Unparsed */
    private function returnStatement(): Stmt
    {
        $this->at++;
        $value = $this->atEndOfStatement() || $this->is('}') ? null : $this->expr(0);
        $this->endOfStatement();

        return $this->made(StmtKind::Return, ['expr' => $value]);
    }

    /** @throws Unparsed */
    private function namespaceStatement(): Stmt
    {
        $this->at++;
        $name = $this->peek()?->kind === TokenKind::Name ? $this->name() : '';
        if ($this->eat('{')) {
            $body = $this->statementsUntil('}');
            $this->expect('}');

            return $this->made(StmtKind::NamespaceDeclaration, ['name' => $name, 'body' => $body]);
        }
        $this->endOfStatement();

        return $this->made(StmtKind::NamespaceDeclaration, ['name' => $name]);
    }

    /** @throws Unparsed */
    private function classStatement(): Stmt
    {
        while ($this->eatWord('abstract') || $this->eatWord('final') || $this->eatWord('readonly')) {
        }

        return $this->made(StmtKind::ClassDeclaration, ['class' => $this->classDeclaration()]);
    }

    /** @throws Unparsed */
    private function functionStatement(Token $token): Stmt
    {
        $this->at++;
        $this->eat('&');
        $name = $this->name();
        $function = $this->functionRest($name, $token->line);
        $function->arrow = false;

        return $this->made(StmtKind::FunctionDeclaration, ['function' => $function]);
    }

    private function otherStatement(): Stmt
    {
        $this->recover();

        return $this->made(StmtKind::Other);
    }

    /** @throws Unparsed */
    private function expressionStatement(): Stmt
    {
        $expr = $this->expr(0);
        $this->endOfStatement();

        return $this->made(StmtKind::Expr, ['expr' => $expr]);
    }

}
