<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * Declarations: `use` imports, classes and their members, parameters and functions.
 *
 * @internal
 */
trait Declarations
{
    /** @throws Unparsed */
    private function useStatement(): Stmt
    {
        $this->at++;
        $kind = 'class';
        if ($this->eatWord('function')) {
            $kind = 'function';
        } elseif ($this->eatWord('const')) {
            $kind = 'const';
        }
        $imports = [];
        do {
            $name = $this->name();
            if ($this->is('\\') && ($this->peekAt(1)?->is('{') ?? false)) {
                // A group use: `use App\Models\{User, Team as Group};`.
                $this->at += 2;
                $prefix = ltrim($name, '\\');
                while (!$this->is('}')) {
                    $this->eatWord('function');
                    $this->eatWord('const');
                    $member = $this->name();
                    $alias = $this->eatWord('as') ? $this->name() : Parser::lastSegment($member);
                    $imports[] = ["{$prefix}\\{$member}", $alias];
                    if (!$this->eat(',')) {
                        break;
                    }
                }
                $this->expect('}');
            } else {
                $alias = $this->eatWord('as') ? $this->name() : Parser::lastSegment($name);
                $imports[] = [ltrim($name, '\\'), $alias];
            }
        } while ($this->eat(','));
        // A trait's `use` in a class body has its own syntax; a closure's is read with the closure.
        if ($this->is('{')) {
            $this->at++;
            $this->skipBalanced('{');

            return $this->made(StmtKind::Other);
        }
        $this->endOfStatement();
        if ($kind !== 'class') {
            return $this->made(StmtKind::Other);
        }

        return $this->made(StmtKind::Use, ['imports' => $imports]);
    }

    /**
     * @return list<string>
     *
     * @throws Unparsed
     */
    private function namesList(): array
    {
        $names = [$this->name()];
        while ($this->eat(',')) {
            $names[] = $this->name();
        }

        return $names;
    }

    /**
     * A class, interface, trait or enum from its keyword.
     *
     * @throws Unparsed
     */
    private function classDeclaration(): ClassNode
    {
        $token = $this->next();
        $kind = strtolower($token->text);
        $name = $this->name();
        if ($kind === 'enum' && $this->eat(':')) {
            $this->name();
        }

        return $this->classRest($name, $kind, $token->line);
    }

    /** @throws Unparsed */
    private function classRest(?string $name, string $kind, int $line): ClassNode
    {
        $extends = [];
        $implements = [];
        while (true) {
            if ($this->eatWord('extends')) {
                $extends = $this->namesList();
            } elseif ($this->eatWord('implements')) {
                $implements = $this->namesList();
            } else {
                break;
            }
        }
        $this->expect('{');
        $members = [];
        while (!$this->eat('}')) {
            if ($this->peek() === null) {
                throw new Unparsed("unterminated {$kind} body");
            }
            $members[] = $this->member();
        }

        return new ClassNode($name, $kind, $extends, $implements, $members, $line);
    }

    /** @throws Unparsed */
    private function member(): Member
    {
        $this->skipAttributes();
        [$start, $line] = $this->start();
        $modifiers = [];
        while (($token = $this->peek()) !== null && $this->isModifier($token)) {
            // `static function`, `public static $x` and `private readonly Foo $x`.
            $modifiers[] = strtolower($token->text);
            $this->at++;
        }
        $other = fn (): Member => new Member(MemberKind::Other, $line, start: $start, end: $this->end());
        if ($this->isWord('use') || $this->isWord('case')) {
            $this->recover();

            return $other();
        }
        if ($this->eatWord('const')) {
            // `const NAME = value;`, with an optional type before the name since PHP 8.3 (`const string TABLE = ...`,
            // `const ?int LIMIT = ...`): the name is the token just before `=`, and what comes before it the type.
            $ahead = 0;
            while (($token = $this->peekAt($ahead)) !== null && !$token->is('=') && !$token->is(';')) {
                $ahead++;
            }
            $this->at += max(0, $ahead - 1);
            $name = $this->name();
            $this->expect('=');
            $value = $this->expr(0);
            while ($this->eat(',')) {
                $this->name();
                $this->expect('=');
                $this->expr(0);
            }
            $this->endOfStatement();

            return new Member(MemberKind::Constant, $line, name: $name, value: $value);
        }
        if ($this->eatWord('function')) {
            $this->eat('&');
            $name = $this->next()->text;
            $function = $this->functionRest($name, $line);

            return new Member(MemberKind::Method, $line, function: $function, modifiers: $modifiers);
        }
        $this->skipType();
        $variable = $this->peek();
        if ($variable === null || $variable->kind !== TokenKind::Variable) {
            $this->recover();

            return $other();
        }
        $this->at++;
        $default = $this->eat('=') ? $this->expr(0) : null;
        if ($this->is('{')) {
            // A property's hooks.
            $this->at++;
            $this->skipBalanced('{');
        } else {
            while ($this->eat(',')) {
                $this->next();
                if ($this->eat('=')) {
                    $this->expr(0);
                }
            }
            $this->endOfStatement();
        }

        return new Member(MemberKind::Property, $line, modifiers: $modifiers, name: substr($variable->text, 1), default: $default);
    }

    private function isModifier(Token $token): bool
    {
        foreach (self::MODIFIERS as $modifier) {
            if ($token->isWord($modifier)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @return list<Param>
     *
     * @throws Unparsed
     */
    private function params(): array
    {
        $this->expect('(');
        $params = [];
        while (!$this->eat(')')) {
            $this->skipAttributes();
            while (($token = $this->peek()) !== null && $this->isModifier($token)) {
                $this->at++;
            }
            $type = $this->skipType();
            $this->eat('&');
            $this->eat('...');
            $token = $this->next();
            if ($token->kind !== TokenKind::Variable) {
                throw new Unparsed("expected a parameter, found `{$token->text}` on line {$token->line}");
            }
            $default = $this->eat('=') ? $this->expr(0) : null;
            if ($this->is('{')) {
                // A promoted property's hooks.
                $this->at++;
                $this->skipBalanced('{');
            }
            $params[] = new Param(substr($token->text, 1), $type, $default);
            if (!$this->eat(',')) {
                $this->expect(')');
                break;
            }
        }

        return $params;
    }

    /**
     * A function's parameters, `use` list, return type and body, from its `(`.
     *
     * @throws Unparsed
     */
    private function functionRest(?string $name, int $line): FunctionNode
    {
        $params = $this->params();
        $uses = [];
        if ($this->eatWord('use')) {
            $this->expect('(');
            while (!$this->eat(')')) {
                $this->eat('&');
                $token = $this->next();
                if ($token->kind === TokenKind::Variable) {
                    $uses[] = substr($token->text, 1);
                }
                $this->eat(',');
            }
        }
        if ($this->eat(':')) {
            $this->skipType();
        }
        if ($this->eat(';')) {
            $body = [];
        } else {
            $this->expect('{');
            $body = $this->statementsUntil('}');
            $this->expect('}');
        }

        return new FunctionNode($name, $params, $uses, $body, false, $line);
    }
}
