<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Text as the SDK reads people's words: blank or not, on one line, and well formed.
 *
 * @internal
 */
final class Text
{
    /** Unicode's White_Space characters, where a summary may be cut: what ends a URL in running text. */
    public const string WHITE_SPACE = '\x{9}-\x{D}\x{20}\x{85}\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}';

    private function __construct() {}

    /** Whether `text` has nothing but white space. */
    public static function blank(string $text): bool
    {
        return preg_match('/^[' . self::WHITE_SPACE . ']*$/u', self::wellFormed($text)) === 1;
    }

    /** `text` on one line, its runs of white space single spaces; null when nothing is left. */
    public static function oneLine(?string $text): ?string
    {
        if ($text === null) {
            return null;
        }
        $words = preg_split('/[' . self::WHITE_SPACE . ']+/u', self::wellFormed($text), -1, PREG_SPLIT_NO_EMPTY);

        return $words === false || $words === [] ? null : implode(' ', $words);
    }

    /** `text` with each byte that isn't part of well-formed UTF-8 as U+FFFD, so JSON can write it. */
    public static function wellFormed(string $text): string
    {
        if (preg_match('//u', $text) === 1) {
            return $text;
        }
        // Each well-formed character as it is, and each other byte as U+FFFD.
        return preg_replace_callback(
            '/[\x00-\x7F]|[\xC2-\xDF][\x80-\xBF]|\xE0[\xA0-\xBF][\x80-\xBF]|[\xE1-\xEC\xEE\xEF][\x80-\xBF]{2}'
                . '|\xED[\x80-\x9F][\x80-\xBF]|\xF0[\x90-\xBF][\x80-\xBF]{2}|[\xF1-\xF3][\x80-\xBF]{3}|\xF4[\x80-\x8F][\x80-\xBF]{2}|(.)/s',
            static fn (array $match): string => isset($match[1]) ? "\u{FFFD}" : $match[0],
            $text,
        ) ?? '';
    }

    /** Whether `character`, one character, is white space. */
    public static function isWhiteSpace(string $character): bool
    {
        return preg_match('/^[' . self::WHITE_SPACE . ']$/u', $character) === 1;
    }

    /** At most the first `bytes` bytes of `text`, well-formed UTF-8, without a character the cut falls inside. */
    public static function cut(string $text, int $bytes): string
    {
        $kept = substr($text, 0, $bytes);
        // A character the cut falls inside leaves at most three bytes of it.
        for ($dropped = 0; $dropped < 3 && $kept !== '' && preg_match('//u', $kept) !== 1; $dropped++) {
            $kept = substr($kept, 0, -1);
        }

        return $kept;
    }
}
