<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Emit;

use GitHubNext\Projections\PhpApi\CallableSignature;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\Modifiers;
use GitHubNext\Projections\PhpApi\Parameter;
use GitHubNext\Projections\PhpApi\Unicode;
use GitHubNext\Projections\PhpApi\Visibility;

/**
 * How declarations are written: their signatures' parts, contract facts and deprecation.
 *
 * @internal
 */
final class Writer
{
    /** What a constructor returns, as the schema asks: the language's void. */
    private const string CONSTRUCTOR_RETURNS = 'void';

    private function __construct() {}

    /** Whether an attribute is PHP's `#[\Deprecated]`, written with or without its namespace. */
    public static function deprecationAttribute(string $attribute): bool
    {
        $name = Unicode::stripAllEnd(Unicode::stripAll($attribute, '#['), ']');
        $name = ltrim(explode('(', $name, 2)[0], '\\');

        return $name === 'Deprecated';
    }

    /**
     * Why a declaration is deprecated, in words: its doc comment's `@deprecated` text, else the `#[\Deprecated]`
     * attribute's message, else `yes`; null when it isn't deprecated.
     */
    public static function deprecation(Declared $declared): ?string
    {
        $attribute = null;
        foreach ($declared->attributes as $candidate) {
            if (self::deprecationAttribute($candidate)) {
                $attribute = $candidate;
                break;
            }
        }
        $message = $attribute === null ? null : self::message($attribute);
        $text = $declared->doc->deprecated;
        if ($text !== null && $text !== '') {
            return $text;
        } elseif ($message !== null && $message !== '') {
            return $message;
        } elseif ($text === null && $message === null && $attribute === null) {
            return null;
        }

        return 'yes';
    }

    /**
     * A `#[\Deprecated]` attribute's message: its first argument, or its `message:` one, when it is a string literal
     * (`#[\Deprecated('Use post()', since: '2.0')]` says `Use post()`), without its quotes.
     */
    private static function message(string $attribute): ?string
    {
        if (!str_starts_with($attribute, '#[') || !str_ends_with($attribute, ']')) {
            return null;
        }
        $inner = substr($attribute, 2, -1);
        $open = strpos($inner, '(');
        if ($open === false) {
            return null;
        }
        $arguments = substr($inner, $open + 1);
        if (!str_ends_with($arguments, ')')) {
            return null;
        }
        $arguments = Unicode::trim(substr($arguments, 0, -1));
        $at = strpos($arguments, 'message:');
        $literal = $at !== false && !str_starts_with($arguments, "'") && !str_starts_with($arguments, '"')
            ? Unicode::trimStart(substr($arguments, $at + strlen('message:')))
            : $arguments;
        $quote = $literal === '' ? null : $literal[0];
        if ($quote !== "'" && $quote !== '"') {
            return null;
        }
        $rest = substr($literal, 1);
        $end = strpos($rest, $quote);

        return $end === false ? null : substr($rest, 0, $end);
    }

    /**
     * The `contract` every declaration starts from, with the facts its `declared` part gives.
     *
     * @return array<string, mixed>
     */
    public static function contract(string $declaration, string $term, Visibility $visibility, Declared $declared): array
    {
        $contract = ['declaration' => $declaration, 'term' => $term, 'visibility' => $visibility->keyword()];
        if ($declared->attributes !== []) {
            $contract['attributes'] = $declared->attributes;
        }
        if ($declared->doc->api) {
            $contract['native'] = ['api' => true];
        }

        return $contract;
    }

    /**
     * Sets `native.<key>` in `contract`.
     *
     * @param array<string, mixed> $contract
     */
    public static function native(array &$contract, string $key, mixed $value): void
    {
        $contract['native'] ??= [];
        $contract['native'][$key] = $value;
    }

    /** The parameter as a signature writes it: `public readonly ?Entry &...$entries = null`. */
    public static function parameter(Parameter $parameter): string
    {
        $parts = [];
        if ($parameter->promotion !== null) {
            $parts[] = self::modifiers($parameter->promotion, false);
        }
        if ($parameter->writtenType !== null) {
            $parts[] = $parameter->writtenType;
        }
        $parts[] = ($parameter->byReference ? '&' : '') . ($parameter->variadic ? '...' : '') . '$' . $parameter->name;
        if ($parameter->default !== null) {
            $parts[] = "= {$parameter->default}";
        }

        return implode(' ', array_filter($parts, static fn (string $part): bool => $part !== ''));
    }

    /**
     * A member's modifiers as PSR-12 orders them: `final`/`abstract`, the visibility and its `(set)` side, `static`,
     * `readonly`. `abstract` is left out for an interface's members, which are all abstract.
     */
    public static function modifiers(Modifiers $modifiers, bool $interface): string
    {
        $parts = [];
        if ($modifiers->final) {
            $parts[] = 'final';
        }
        if ($modifiers->abstract && !$interface) {
            $parts[] = 'abstract';
        }
        if ($modifiers->visibility !== null || $modifiers->set === null) {
            $parts[] = $modifiers->visibility()->keyword();
        }
        if ($modifiers->set !== null) {
            $parts[] = "{$modifiers->set->keyword()}(set)";
        }
        if ($modifiers->static) {
            $parts[] = 'static';
        }
        if ($modifiers->readonly) {
            $parts[] = 'readonly';
        }

        return implode(' ', $parts);
    }

    /** A callable's parameters and return type as a signature writes them: `(string $key, int $limit = 10): array`. */
    public static function callable(CallableSignature $callable): string
    {
        $written = '(' . implode(', ', array_map(self::parameter(...), $callable->parameters)) . ')';
        if ($callable->returns !== null) {
            $written .= ": {$callable->returns}";
        }

        return $written;
    }

    /**
     * A callable's `contract.signatures` entry: its parameters and what it returns.
     *
     * @return array<string, mixed>
     */
    public static function signature(CallableSignature $callable, bool $constructor): array
    {
        $parameters = [];
        foreach ($callable->parameters as $parameter) {
            $fact = [
                'name' => $parameter->name,
                'type' => ['text' => $parameter->writtenType ?? ''],
                'optional' => $parameter->default !== null || $parameter->variadic,
                'variadic' => $parameter->variadic,
                'passing' => $parameter->byReference ? 'ref' : 'value',
            ];
            if ($parameter->default !== null) {
                $fact['default'] = $parameter->default;
            }
            if ($parameter->attributes !== []) {
                $fact['attributes'] = $parameter->attributes;
            }
            $parameters[] = $fact;
        }
        $returns = $constructor ? self::CONSTRUCTOR_RETURNS : ($callable->returns ?? '');

        return ['parameters' => $parameters, 'returns' => ['text' => $returns]];
    }

    /**
     * A property's accessors: read with its visibility; written with its `(set)` visibility, else its own, unless it is
     * readonly or private to write, or declares hooks without a `set` hook.
     *
     * @param list<string>|null $hooks
     *
     * @return array<string, string>
     */
    public static function access(Visibility $visibility, ?Visibility $set, bool $readonly, ?array $hooks): array
    {
        $access = ['read' => $visibility->keyword()];
        $write = $set ?? $visibility;
        $settable = $hooks === null || $hooks === [] || in_array('set', $hooks, true);
        if (!$readonly && $write !== Visibility::Private && $settable) {
            $access['write'] = $write->keyword();
        }

        return $access;
    }
}
