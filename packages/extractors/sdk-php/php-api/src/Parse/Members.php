<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

use GitHubNext\Projections\PhpApi\CallableSignature;
use GitHubNext\Projections\PhpApi\ClassConstant;
use GitHubNext\Projections\PhpApi\ClassKind;
use GitHubNext\Projections\PhpApi\ClassLike;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\EnumCase;
use GitHubNext\Projections\PhpApi\Method;
use GitHubNext\Projections\PhpApi\Modifiers;
use GitHubNext\Projections\PhpApi\Property;

/** The parser's classes, interfaces, traits and enums: a header and the members of its body. */
trait Members
{
    /** The constructor's name, whose promoted parameters are properties too. */
    private const string CONSTRUCTOR = '__construct';

    /** @param list<string> $attributes */
    private function classLike(int $start, array $attributes, Modifiers $modifiers): void
    {
        $keyword = $this->name();
        $kind = ClassKind::named(strtolower($keyword->text)) ?? throw $this->error('expected a class');
        $name = $this->name();
        $class = new ClassLike($this->declared($start, $name, $attributes), $kind, $modifiers);
        if ($kind === ClassKind::Enum && $this->eat(':')) {
            $class->backing = Printer::type($this->until(['implements', '{']));
        }
        if ($this->eat('extends')) {
            $class->extends = self::names($this->until(['implements', '{']));
        }
        if ($this->eat('implements')) {
            $class->implements = self::names($this->until(['{']));
        }
        $this->expect('{');
        $this->classBody($class);
        $this->push($class);
    }

    private function classBody(ClassLike $class): void
    {
        while (true) {
            $start = $this->i;
            $attributes = $this->attributes();
            if ($this->eat('}')) {
                return;
            } elseif ($this->peek(0) === null) {
                throw $this->error("the body of {$class->declared->name} is never closed");
            } elseif ($this->eat('use')) {
                array_push($class->traits, ...self::names($this->until([';', '{'])));
                if ($this->at('{')) {
                    $this->group();
                } else {
                    $this->expect(';');
                }
                continue;
            } elseif ($this->at('case') && $this->peek(1)?->kind === TokenKind::Name) {
                $this->i++;
                $name = $this->name();
                $declared = $this->declared($start, $name, $attributes);
                $value = $this->eat('=') ? Printer::expression($this->until([';'])) : null;
                $this->expect(';');
                $class->members[] = new EnumCase($declared, $value);
                continue;
            }
            $modifiers = $this->memberModifiers();
            if ($this->eat('const')) {
                $this->classConstants($class, $start, $attributes, $modifiers);
            } elseif ($this->eat('function')) {
                $byReference = $this->eat('&');
                $name = $this->name();
                $declared = $this->declared($start, $name, $attributes);
                $callable = $this->callable($byReference);
                if ($this->at('{')) {
                    $this->group();
                } else {
                    $this->expect(';');
                }
                $class->members[] = new Method($declared, $modifiers, $callable);
                array_push($class->members, ...self::promotedProperties($declared, $callable));
            } else {
                $this->properties($start, $attributes, $modifiers, $class);
            }
        }
    }

    /** @param list<string> $attributes */
    private function classConstants(ClassLike $class, int $start, array $attributes, Modifiers $modifiers): void
    {
        $line = $this->line();
        // A type before the first name types every constant declared with it (`const string A = 'a', B = 'b'`). Each
        // has modifiers of its own, so a stage that changes one's changes no other's.
        $sharedType = null;
        foreach (self::split($this->until([';'])) as $part) {
            $at = self::position($part, '=') ?? throw new ParseException($line, 'a constant has no value');
            if ($at === 0) {
                throw new ParseException($line, 'a constant has no name');
            }
            $name = $part[$at - 1];
            $writtenType = array_slice($part, 0, $at - 1);
            if ($writtenType !== []) {
                $sharedType = Printer::type($writtenType);
            }
            $declared = $this->declared($start, $name, $attributes);
            $class->members[] = new ClassConstant($declared, clone $modifiers, $sharedType, Printer::expression(array_slice($part, $at + 1)));
        }
        $this->expect(';');
    }

    /**
     * One or more properties declared together (`public int $a = 1, $b;`), or one with hooks.
     *
     * @param list<string> $attributes
     */
    private function properties(int $start, array $attributes, Modifiers $modifiers, ClassLike $class): void
    {
        $typeStart = $this->i;
        while (($token = $this->peek(0)) !== null && $token->kind !== TokenKind::Variable && !$token->is(';') && !$token->is('}')) {
            $this->i++;
        }
        $writtenType = array_slice($this->tokens, $typeStart, $this->i - $typeStart);
        while (true) {
            $variable = $this->peek(0);
            if ($variable === null || $variable->kind !== TokenKind::Variable) {
                throw $this->error('expected a property, method, constant or trait');
            }
            $this->i++;
            $declared = $this->declared($start, $variable, $attributes);
            $default = $this->eat('=') ? Printer::expression($this->until([',', ';', '{'])) : null;
            $hooks = $this->at('{') ? $this->hooks() : null;
            $class->members[] = new Property($declared, clone $modifiers, $writtenType === [] ? null : Printer::type($writtenType), $default, $hooks, false);
            if ($this->eat(',')) {
                continue;
            } elseif ($this->peek(0)?->kind !== TokenKind::Variable) {
                $this->eat(';');
                return;
            }
        }
    }

    /**
     * The properties a constructor's promoted parameters declare (`public function __construct(public readonly string
     * $id)`), each a member of its own after the constructor: shown by its own visibility, whatever the constructor's,
     * and kept or left out by `Api::retain` on its own, while the constructor's signature still lists its parameter.
     *
     * @return list<Property>
     */
    private static function promotedProperties(Declared $declared, CallableSignature $callable): array
    {
        if (strlen($declared->name) !== strlen(self::CONSTRUCTOR) || strcasecmp($declared->name, self::CONSTRUCTOR) !== 0) {
            return [];
        }
        $properties = [];
        foreach ($callable->parameters as $parameter) {
            if ($parameter->promotion !== null) {
                $properties[] = new Property(
                    new Declared($parameter->name, $parameter->line, clone $parameter->doc, $parameter->attributes),
                    clone $parameter->promotion,
                    $parameter->writtenType,
                    null,
                    null,
                    true,
                );
            }
        }

        return $properties;
    }
}
