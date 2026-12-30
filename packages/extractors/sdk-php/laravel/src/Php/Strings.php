<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

use GitHubNext\Projections\Laravel\Unicode;

/**
 * The lexer's strings: single- and double-quoted strings, heredocs and nowdocs (their labels, closing indentation and
 * line breaks), where a quoted string ends, and decoding a string's escapes.
 *
 * @internal
 */
trait Strings
{
    private function singleQuoted(int $start, int $line): string
    {
        $value = '';
        $length = strlen($this->source);
        for ($at = $start + 1; $at < $length; $at++) {
            $c = $this->source[$at];
            if ($c === "'") {
                $this->advanceTo($at + 1);

                return $value;
            } elseif ($c === '\\') {
                if ($at + 1 >= $length) {
                    break;
                }
                $next = $this->source[++$at];
                $value .= $next === "'" || $next === '\\' ? $next : "\\{$next}";
            } else {
                $value .= $c;
            }
        }
        throw new SyntaxException("{$this->path}:{$line}: unterminated string");
    }

    /** @return array{string, bool} */
    private function doubleQuoted(string $quote, int $start, int $line): array
    {
        $end = self::closingQuote($this->source, $start + 1, $quote);
        if ($end === null) {
            throw new SyntaxException("{$this->path}:{$line}: unterminated string");
        }
        $decoded = self::decode(substr($this->source, $start + 1, $end - $start - 1), $quote);
        $this->advanceTo($end + 1);

        return $decoded;
    }

    /**
     * The label of a heredoc or nowdoc starting here, whether it is a nowdoc, and the length of its opening line.
     *
     * @return array{string, bool, int}|null
     */
    private function heredocLabel(): ?array
    {
        // The label, its quotes and the line break after them are all on the line `<<<` is on.
        $eol = strpos($this->source, "\n", $this->at + 3);
        $rest = substr($this->source, $this->at + 3, $eol === false ? null : $eol + 1 - $this->at - 3);
        $trimmed = ltrim($rest, " \t");
        $skipped = strlen($rest) - strlen($trimmed);
        if ($trimmed === '') {
            return null;
        }
        $opener = $trimmed[0];
        [$nowdoc, $quote, $body] = match ($opener) {
            "'" => [true, 1, substr($trimmed, 1)],
            '"' => [false, 1, substr($trimmed, 1)],
            default => [false, 0, $trimmed],
        };
        $label = '';
        while (isset($body[strlen($label)]) && self::nameChar($body[strlen($label)])) {
            $label .= $body[strlen($label)];
        }
        if ($label === '' || !self::nameStart($label)) {
            return null;
        }
        $after = substr($body, strlen($label));
        // A quoted label is closed by the quote it opened with.
        if ($quote === 1) {
            if (!str_starts_with($after, $opener)) {
                return null;
            }
            $after = substr($after, 1);
        }
        if (!str_starts_with($after, "\n") && !str_starts_with($after, "\r\n")) {
            return null;
        }
        $newline = str_starts_with($after, "\n") ? 1 : 2;

        return [$label, $nowdoc, 3 + $skipped + $quote * 2 + strlen($label) + $newline];
    }

    /** @return array{string, bool} */
    private function heredoc(int $line): array
    {
        [$label, $nowdoc, $opening] = $this->heredocLabel() ?? throw new \LogicException('checked by the caller');
        $bodyStart = $this->at + $opening;
        // The closing label is the first line that, indentation aside, starts with it and continues with no name character.
        $offset = 0;
        $closing = null;
        $length = strlen($this->source);
        for ($at = $bodyStart; $at < $length; $at += strlen($text)) {
            $eol = strpos($this->source, "\n", $at);
            $text = substr($this->source, $at, $eol === false ? null : $eol + 1 - $at);
            $content = ltrim($text, " \t");
            if (str_starts_with($content, $label) && !self::nameChar(Unicode::charAt($content, strlen($label)))) {
                $closing = [$offset, strlen($text) - strlen($content)];
                break;
            }
            $offset += strlen($text);
        }
        if ($closing === null) {
            throw new SyntaxException("{$this->path}:{$line}: unterminated heredoc <<<{$label}");
        }
        [$offset, $indentation] = $closing;
        $raw = substr($this->source, $bodyStart, $offset);
        $raw = str_ends_with($raw, "\n") ? substr($raw, 0, -1) : $raw;
        $raw = str_ends_with($raw, "\r") ? substr($raw, 0, -1) : $raw;
        $lines = array_map(static function (string $text) use ($indentation): string {
            $removable = strlen($text) - strlen(ltrim($text, " \t"));

            return substr($text, min($removable, $indentation));
        }, explode("\n", $raw));
        $joined = implode("\n", $lines);
        $decoded = $nowdoc ? [$joined, false] : self::decode($joined, null);
        $this->advanceTo($bodyStart + $offset + $indentation + strlen($label));

        return $decoded;
    }

    /**
     * The offset in `text` of the `quote` that closes a double-quoted string whose body starts at `from`, past escapes
     * and the strings nested in its `{$…}` interpolations. It reads `text` in place, copying none of it.
     */
    private static function closingQuote(string $text, int $from, string $quote): ?int
    {
        $length = strlen($text);
        // The braces open in the current `{$…}` interpolation.
        $depth = 0;
        for ($index = $from; $index < $length; $index++) {
            $c = $text[$index];
            $next = $text[$index + 1] ?? '';
            if ($c === '\\' && $depth === 0) {
                $index += strlen(Unicode::charAt($text, $index + 1));
            } elseif ($c === '{' && $depth === 0 && $next === '$') {
                $depth = 1;
            } elseif ($c === '{' && $depth > 0) {
                $depth++;
            } elseif ($c === '}' && $depth > 0) {
                $depth--;
            } elseif (($c === '"' || $c === "'") && $depth > 0) {
                // A string inside an interpolation: skip to its own closing quote.
                $nested = $c === '"' ? self::closingQuote($text, $index + 1, '"') : self::singleQuoteEnd($text, $index + 1);
                if ($nested === null) {
                    return null;
                }
                $index = $nested;
            } elseif ($c === $quote && $depth === 0) {
                return $index;
            }
        }

        return null;
    }

    /** The offset in `body` of the `'` that closes a single-quoted string starting at `from`, past its escapes. */
    private static function singleQuoteEnd(string $body, int $from): ?int
    {
        $escaped = false;
        for ($i = $from, $length = strlen($body); $i < $length; $i++) {
            $c = $body[$i];
            if (!$escaped && $c === "'") {
                return $i;
            }
            $escaped = !$escaped && $c === '\\';
        }

        return null;
    }

    /**
     * Decodes a double-quoted string's or heredoc's escapes; `quote` is the quote that `\` may escape. Interpolations
     * are kept as written; the second value says whether there are any.
     *
     * @return array{string, bool}
     */
    private static function decode(string $raw, ?string $quote): array
    {
        $value = '';
        $interpolated = false;
        $length = strlen($raw);
        for ($at = 0; $at < $length; $at++) {
            $c = $raw[$at];
            $next = $raw[$at + 1] ?? '';
            if ($c === '\\') {
                if ($next === '') {
                    $value .= '\\';
                    continue;
                }
                $at++;
                $value .= match ($next) {
                    'n' => "\n",
                    't' => "\t",
                    'r' => "\r",
                    'v' => "\x0B",
                    'e' => "\x1B",
                    'f' => "\x0C",
                    '0' => "\0",
                    '\\' => '\\',
                    '$' => '$',
                    default => $next === $quote ? $next : "\\{$next}",
                };
            } elseif ($c === '$' && (self::nameStart($next) || $next === '{')) {
                $interpolated = true;
                $value .= $c;
            } elseif ($c === '{' && $next === '$') {
                $interpolated = true;
                $value .= $c;
            } else {
                $value .= $c;
            }
        }

        return [$value, $interpolated];
    }
}
