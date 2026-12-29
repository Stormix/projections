<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/**
 * Reads JSON strictly, as the Rust built-in read `composer.json` (serde_json): objects as `\stdClass`, the last of a
 * key given twice kept, nesting at most 127 deep, an integer past 64 bits or a number out of a double's range refused,
 * and an error naming what it expected and where, by line and the byte column on it (from 0), in the same words.
 *
 * @internal
 */
final class JsonReader
{
    /** How deep arrays and objects may nest. */
    private const int MAX_DEPTH = 128;

    private int $i = 0;
    private int $remaining = self::MAX_DEPTH;
    private readonly int $length;

    private function __construct(private readonly string $text)
    {
        $this->length = strlen($text);
    }

    /**
     * The value `text` holds.
     *
     * @throws JsonSyntaxException it isn't JSON
     */
    public static function read(string $text): mixed
    {
        $reader = new self($text);
        $value = $reader->value();
        if ($reader->whitespace() !== null) {
            throw $reader->peekError('trailing characters');
        }

        return $value;
    }

    private function peek(): ?string
    {
        return $this->i < $this->length ? $this->text[$this->i] : null;
    }

    /** The next byte, read. */
    private function next(): ?string
    {
        return $this->i < $this->length ? $this->text[$this->i++] : null;
    }

    /** The first byte that isn't whitespace, not read; null at the end. */
    private function whitespace(): ?string
    {
        while (($c = $this->peek()) === ' ' || $c === "\n" || $c === "\t" || $c === "\r") {
            $this->i++;
        }

        return $this->peek();
    }

    /** An error at the byte just read. */
    private function error(string $reason): JsonSyntaxException
    {
        return $this->at($this->i, $reason);
    }

    /** An error at the byte about to be read. */
    private function peekError(string $reason): JsonSyntaxException
    {
        return $this->at(min($this->length, $this->i + 1), $reason);
    }

    private function at(int $index, string $reason): JsonSyntaxException
    {
        $before = substr($this->text, 0, $index);
        $newline = strrpos($before, "\n");
        $start = $newline === false ? 0 : $newline + 1;

        return new JsonSyntaxException($reason, 1 + substr_count($before, "\n", 0, $start), $index - $start);
    }

    private function value(): mixed
    {
        $peek = $this->whitespace() ?? throw $this->peekError('EOF while parsing a value');
        switch ($peek) {
            case 'n':
                $this->i++;
                $this->ident('ull');
                return null;
            case 't':
                $this->i++;
                $this->ident('rue');
                return true;
            case 'f':
                $this->i++;
                $this->ident('alse');
                return false;
            case '-':
                $this->i++;
                return $this->integer(false);
            case '"':
                $this->i++;
                return $this->string();
            case '[':
                $this->enter();
                $this->i++;
                $list = $this->list();
                $this->remaining++;
                $this->endList();
                return $list;
            case '{':
                $this->enter();
                $this->i++;
                $object = $this->object();
                $this->remaining++;
                $this->endObject();
                return $object;
            default:
                if ($peek >= '0' && $peek <= '9') {
                    return $this->integer(true);
                }
                throw $this->peekError('expected value');
        }
    }

    private function enter(): void
    {
        $this->remaining--;
        if ($this->remaining === 0) {
            throw $this->peekError('recursion limit exceeded');
        }
    }

    private function ident(string $rest): void
    {
        for ($index = 0; $index < strlen($rest); $index++) {
            $next = $this->next();
            if ($next === null) {
                throw $this->error('EOF while parsing a value');
            } elseif ($next !== $rest[$index]) {
                throw $this->error('expected ident');
            }
        }
    }

    /** @return list<mixed> */
    private function list(): array
    {
        $items = [];
        $first = true;
        while (true) {
            $peek = $this->whitespace() ?? throw $this->peekError('EOF while parsing a list');
            if ($peek === ']') {
                return $items;
            } elseif ($first) {
                $first = false;
            } elseif ($peek === ',') {
                $this->i++;
                $after = $this->whitespace();
                if ($after === ']') {
                    throw $this->peekError('trailing comma');
                } elseif ($after === null) {
                    throw $this->peekError('EOF while parsing a value');
                }
            } else {
                throw $this->peekError('expected `,` or `]`');
            }
            $items[] = $this->value();
        }
    }

    private function endList(): void
    {
        $peek = $this->whitespace();
        if ($peek === ']') {
            $this->i++;
            return;
        } elseif ($peek === ',') {
            $this->i++;
            throw $this->whitespace() === ']' ? $this->peekError('trailing comma') : $this->peekError('trailing characters');
        } elseif ($peek === null) {
            throw $this->peekError('EOF while parsing a list');
        }
        throw $this->peekError('trailing characters');
    }

    private function object(): \stdClass
    {
        // Fields are gathered first: a property named from a key that starts with NUL can only be made by a cast.
        $fields = [];
        $first = true;
        while (true) {
            $peek = $this->whitespace() ?? throw $this->peekError('EOF while parsing an object');
            if ($peek === '}') {
                return (object) $fields;
            } elseif ($first) {
                $first = false;
                if ($peek !== '"') {
                    throw $this->peekError('key must be a string');
                }
            } elseif ($peek === ',') {
                $this->i++;
                $after = $this->whitespace();
                if ($after === '}') {
                    throw $this->peekError('trailing comma');
                } elseif ($after === null) {
                    throw $this->peekError('EOF while parsing a value');
                } elseif ($after !== '"') {
                    throw $this->peekError('key must be a string');
                }
            } else {
                throw $this->peekError('expected `,` or `}`');
            }
            $this->i++;
            $key = $this->string();
            $colon = $this->whitespace();
            if ($colon === null) {
                throw $this->peekError('EOF while parsing an object');
            } elseif ($colon !== ':') {
                throw $this->peekError('expected `:`');
            }
            $this->i++;
            $fields[$key] = $this->value();
        }
    }

    private function endObject(): void
    {
        $peek = $this->whitespace();
        if ($peek === '}') {
            $this->i++;
            return;
        } elseif ($peek === ',') {
            throw $this->peekError('trailing comma');
        } elseif ($peek === null) {
            throw $this->peekError('EOF while parsing an object');
        }
        throw $this->peekError('trailing characters');
    }

    /** A string's contents, after its opening quote, past its closing one. */
    private function string(): string
    {
        $value = '';
        while (true) {
            $run = strcspn($this->text, "\"\\\x00\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0A\x0B\x0C\x0D\x0E\x0F\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1A\x1B\x1C\x1D\x1E\x1F", $this->i);
            $value .= substr($this->text, $this->i, $run);
            $this->i += $run;
            if ($this->i === $this->length) {
                throw $this->error('EOF while parsing a string');
            }
            $c = $this->text[$this->i];
            if ($c === '"') {
                $this->i++;
                return $value;
            } elseif ($c === '\\') {
                $this->i++;
                $value .= $this->escape();
            } else {
                $this->i++;
                throw $this->error('control character (\\u0000-\\u001F) found while parsing a string');
            }
        }
    }

    private function escape(): string
    {
        $c = $this->next() ?? throw $this->error('EOF while parsing a string');

        return match ($c) {
            '"' => '"',
            '\\' => '\\',
            '/' => '/',
            'b' => "\x08",
            'f' => "\x0C",
            'n' => "\n",
            'r' => "\r",
            't' => "\t",
            'u' => $this->unicodeEscape(),
            default => throw $this->error('invalid escape'),
        };
    }

    private function hex(): int
    {
        if ($this->i + 4 > $this->length) {
            $this->i = $this->length;
            throw $this->error('EOF while parsing a string');
        }
        $digits = substr($this->text, $this->i, 4);
        $this->i += 4;
        if (strspn($digits, '0123456789abcdefABCDEF') !== 4) {
            throw $this->error('invalid escape');
        }

        return (int) hexdec($digits);
    }

    private function unicodeEscape(): string
    {
        $n = $this->hex();
        if ($n >= 0xDC00 && $n <= 0xDFFF) {
            throw $this->error('lone leading surrogate in hex escape');
        } elseif ($n < 0xD800 || $n > 0xDBFF) {
            return self::utf8($n);
        }
        foreach (['\\', 'u'] as $expected) {
            if ($this->peek() === null) {
                throw $this->error('EOF while parsing a string');
            } elseif ($this->peek() !== $expected) {
                $this->i++;
                throw $this->error('unexpected end of hex escape');
            }
            $this->i++;
        }
        $low = $this->hex();
        if ($low < 0xDC00 || $low > 0xDFFF) {
            throw $this->error('lone leading surrogate in hex escape');
        }

        return self::utf8(((($n - 0xD800) << 10) | ($low - 0xDC00)) + 0x10000);
    }

    /** The code point `n` as UTF-8. */
    private static function utf8(int $n): string
    {
        return match (true) {
            $n < 0x80 => chr($n),
            $n < 0x800 => chr(0xC0 | ($n >> 6)) . chr(0x80 | ($n & 0x3F)),
            $n < 0x10000 => chr(0xE0 | ($n >> 12)) . chr(0x80 | (($n >> 6) & 0x3F)) . chr(0x80 | ($n & 0x3F)),
            default => chr(0xF0 | ($n >> 18)) . chr(0x80 | (($n >> 12) & 0x3F)) . chr(0x80 | (($n >> 6) & 0x3F)) . chr(0x80 | ($n & 0x3F)),
        };
    }

    /** A number, after its sign: an integer while one fits 64 bits, else a double. */
    private function integer(bool $positive): int|float
    {
        $first = $this->next() ?? throw $this->error('EOF while parsing a value');
        if ($first === '0') {
            $peek = $this->peek();
            if ($peek !== null && $peek >= '0' && $peek <= '9') {
                throw $this->peekError('invalid number');
            }
            return $this->number($positive, '0');
        } elseif ($first < '1' || $first > '9') {
            throw $this->error('invalid number');
        }
        $digits = $first;
        while (($peek = $this->peek()) !== null && $peek >= '0' && $peek <= '9') {
            $this->i++;
            $digits .= $peek;
        }

        return $this->number($positive, $digits);
    }

    /** The rest of a number whose integer digits are `digits`: its fraction and exponent, if it has them. */
    private function number(bool $positive, string $digits): int|float
    {
        $peek = $this->peek();
        $fraction = '';
        if ($peek === '.') {
            $this->i++;
            while (($c = $this->peek()) !== null && $c >= '0' && $c <= '9') {
                $this->i++;
                $fraction .= $c;
            }
            if ($fraction === '') {
                throw $this->peek() === null ? $this->peekError('EOF while parsing a value') : $this->peekError('invalid number');
            }
            $peek = $this->peek();
        }
        $exponent = null;
        if ($peek === 'e' || $peek === 'E') {
            $exponent = $this->exponent(trim($digits . $fraction, '0') === '');
            if (is_float($exponent)) {
                return $positive ? 0.0 : -0.0;
            }
        }
        if ($fraction === '' && $exponent === null) {
            // An integer that round-trips through PHP's: one past 64 bits saturates, and `-0` reads as zero, so neither
            // does, and each is read as a float. A cast, as `ext-filter` isn't among the extensions PHP always has.
            $written = ($positive ? '' : '-') . $digits;
            $integer = (int) $written;
            if ((string) $integer === $written) {
                return $integer;
            }
        }
        $written = ($positive ? '' : '-') . $digits . ($fraction === '' ? '' : ".{$fraction}") . ($exponent === null ? '' : "e{$exponent}");
        $value = (float) $written;
        if (is_infinite($value)) {
            throw $this->error('number out of range');
        }

        return $value;
    }

    /**
     * A number's exponent, after its `e`: its value, or `0.0` for one too large to hold whose number is then zero (a
     * zero `significand`, or a negative exponent). One too large for a number that isn't zero is out of range.
     */
    private function exponent(bool $zeroSignificand): int|float
    {
        $this->i++;
        $positive = true;
        $sign = $this->peek();
        if ($sign === '+' || $sign === '-') {
            $this->i++;
            $positive = $sign === '+';
        }
        $next = $this->next() ?? throw $this->error('EOF while parsing a value');
        if ($next < '0' || $next > '9') {
            throw $this->error('invalid number');
        }
        $exponent = (int) $next;
        while (($c = $this->peek()) !== null && $c >= '0' && $c <= '9') {
            $this->i++;
            if ($exponent > intdiv(2147483647 - (int) $c, 10)) {
                if (!$zeroSignificand && $positive) {
                    throw $this->error('number out of range');
                }
                while (($c = $this->peek()) !== null && $c >= '0' && $c <= '9') {
                    $this->i++;
                }
                return 0.0;
            }
            $exponent = $exponent * 10 + (int) $c;
        }

        return $positive ? $exponent : -$exponent;
    }
}
