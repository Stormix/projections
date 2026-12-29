<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * Control flow: `if` with its `elseif`s and `else`, loops' headers and bodies (`do … while` among them), `switch`, and
 * `try` with its catches and `finally`.
 *
 * @internal
 */
trait ControlFlow
{
    /** @throws Unparsed */
    private function doStatement(): Stmt
    {
        $line = $this->keyword();
        $body = $this->body('do', $line);
        if (!$this->eatWord('while')) {
            throw new Unparsed('expected `while` after a `do` block');
        }
        $header = [$this->parenthesized()];
        $this->endOfStatement();

        return $this->made(StmtKind::Loop, ['keyword' => 'do', 'header' => $header, 'body' => $body]);
    }

    /** @throws Unparsed */
    private function tryStatement(): Stmt
    {
        $body = $this->body('try', $this->keyword());
        $catches = [];
        while ($this->isWord('catch')) {
            $line = $this->keyword();
            $this->expect('(');
            $this->skipBalanced('(');
            $catches[] = $this->body('catch', $line);
        }
        $finally = $this->isWord('finally') ? $this->body('finally', $this->keyword()) : null;

        return $this->made(StmtKind::Try, ['body' => $body, 'catches' => $catches, 'finally' => $finally]);
    }

    /** @throws Unparsed */
    private function ifStatement(): Stmt
    {
        $line = $this->keyword();
        $branches = [];
        $condition = $this->parenthesized();
        $body = $this->controlBody(['elseif', 'else', 'endif'], 'if', $line);
        $branches[] = [$condition, $body];
        $otherwise = null;
        while (true) {
            $elseIf = $this->isWord('else') && ($this->peekAt(1)?->isWord('if') ?? false);
            if ($this->isWord('elseif') || $elseIf) {
                $line = $this->keyword();
                if ($elseIf) {
                    $this->at++;
                }
                $condition = $this->parenthesized();
                $body = $this->controlBody(['elseif', 'else', 'endif'], $elseIf ? 'else if' : 'elseif', $line);
                $branches[] = [$condition, $body];
            } elseif ($this->isWord('else')) {
                $otherwise = $this->controlBody(['endif'], 'else', $this->keyword());
                break;
            } else {
                break;
            }
        }
        if ($this->eatWord('endif')) {
            $this->endOfStatement();
        }

        return $this->made(StmtKind::If, ['branches' => $branches, 'otherwise' => $otherwise]);
    }

    /** @throws Unparsed */
    private function loopStatement(string $keyword): Stmt
    {
        $line = $this->keyword();
        $this->expect('(');
        $header = [];
        while (!$this->is(')')) {
            if ($this->eat(';') || $this->eat(',') || $this->eatWord('as') || $this->eat('=>') || $this->eat('&')) {
                continue;
            }
            $header[] = $this->expr(0);
        }
        $this->expect(')');
        $end = "end{$keyword}";
        if ($keyword === 'switch') {
            $body = $this->switchBody();
        } elseif ($keyword === 'while' && $this->eat(';')) {
            $body = [];
        } else {
            $body = $this->controlBody([$end], $keyword, $line);
        }
        if ($this->eatWord($end)) {
            $this->endOfStatement();
        }

        return $this->made(StmtKind::Loop, ['keyword' => $keyword, 'header' => $header, 'body' => $body]);
    }

    /**
     * @return list<Stmt>
     *
     * @throws Unparsed
     */
    private function switchBody(): array
    {
        $alternative = $this->eat(':');
        if (!$alternative) {
            $this->expect('{');
        }
        $close = $alternative ? 'endswitch' : '}';
        $body = [];
        while (true) {
            if ($this->peek() === null) {
                throw new Unparsed('unterminated switch');
            } elseif ($this->is($close) || $this->isWord($close)) {
                if (!$alternative) {
                    $this->at++;
                }

                return $body;
            } elseif ($this->eatWord('case')) {
                $this->expr(0);
                if (!($this->eat(':') || $this->eat(';'))) {
                    throw new Unparsed('expected `:` after a case');
                }
            } elseif ($this->eatWord('default')) {
                if (!($this->eat(':') || $this->eat(';'))) {
                    throw new Unparsed('expected `:` after default');
                }
            } else {
                $body[] = $this->statement();
            }
        }
    }

    /** Reads a control structure's keyword, and gives the line it is on. */
    private function keyword(): int
    {
        $token = $this->peek() ?? throw new Unparsed('unexpected end of file');
        $this->at++;

        return $token->line;
    }
}
