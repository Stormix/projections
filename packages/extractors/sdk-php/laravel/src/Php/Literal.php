<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A value PHP source writes as data: a string, a number as written, a boolean, `null`, or an array of them. */
final readonly class Literal
{
    /**
     * @param string|bool|null $value a string's or number's text, or a boolean's value
     * @param list<array{?Literal, Literal}> $items an array's items: each one's key, if written, and its value
     */
    private function __construct(public LiteralKind $kind, public string|bool|null $value = null, public array $items = []) {}

    public static function string(string $value): self
    {
        return new self(LiteralKind::String, $value);
    }

    /** A number, as written (`1_000` without its separators). */
    public static function number(string $value): self
    {
        return new self(LiteralKind::Number, $value);
    }

    public static function bool(bool $value): self
    {
        return new self(LiteralKind::Bool, $value);
    }

    public static function null(): self
    {
        return new self(LiteralKind::Null);
    }

    /** @param list<array{?Literal, Literal}> $items */
    public static function array(array $items): self
    {
        return new self(LiteralKind::Array, null, $items);
    }

    /** A string's value; null for anything else. */
    public function asString(): ?string
    {
        return $this->kind === LiteralKind::String ? (string) $this->value : null;
    }

    /** A string, a number or a boolean as PHP converts it to a string; null for an array. */
    public function toText(): ?string
    {
        return match ($this->kind) {
            LiteralKind::String, LiteralKind::Number => (string) $this->value,
            LiteralKind::Bool => $this->value === true ? '1' : '',
            LiteralKind::Null => '',
            LiteralKind::Array => null,
        };
    }

    /**
     * A string, or each string of a list, as `(array) $value` and Laravel's variadic arguments read them; null when one
     * isn't text.
     *
     * @return list<string>|null
     */
    public function strings(): ?array
    {
        if ($this->kind !== LiteralKind::Array) {
            $text = $this->toText();

            return $text === null ? null : [$text];
        }
        $strings = [];
        foreach ($this->items as [, $value]) {
            $text = $value->toText();
            if ($text === null) {
                return null;
            }
            $strings[] = $text;
        }

        return $strings;
    }

    /** An array's value at the string `key`: the last one written. */
    public function get(string $key): ?self
    {
        if ($this->kind !== LiteralKind::Array) {
            return null;
        }
        foreach (array_reverse($this->items) as [$itemKey, $value]) {
            if ($itemKey?->toText() === $key) {
                return $value;
            }
        }

        return null;
    }

    /** As PHP would write it: `'web'`, `['auth', 'verified']`, `true`. */
    public function display(): string
    {
        return match ($this->kind) {
            LiteralKind::String => "'" . str_replace(["\\", "'"], ["\\\\", "\\'"], (string) $this->value) . "'",
            LiteralKind::Number => (string) $this->value,
            LiteralKind::Bool => $this->value === true ? 'true' : 'false',
            LiteralKind::Null => 'null',
            LiteralKind::Array => '[' . implode(', ', array_map(
                static fn (array $item): string => $item[0] === null ? $item[1]->display() : "{$item[0]->display()} => {$item[1]->display()}",
                $this->items,
            )) . ']',
        };
    }

    /** Whether it is `false`. */
    public function isFalse(): bool
    {
        return $this->kind === LiteralKind::Bool && $this->value === false;
    }
}
