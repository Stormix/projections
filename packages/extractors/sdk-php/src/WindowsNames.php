<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The repository-relative names Windows can't create, which the runner skips there, and so does reading a Git tree.
 *
 * @internal
 */
final class WindowsNames
{
    /** The characters Windows doesn't allow in a file's name. */
    private const string FORBIDDEN = '<>:"|?*\\';

    /** The first character code Windows allows in a file's name; those below it are control characters. */
    private const int FIRST_ALLOWED = 32;

    /** The device names Windows reserves, whatever extension follows them. */
    private const array RESERVED = ['CON', 'PRN', 'AUX', 'NUL'];

    /** The numbered device names Windows reserves, each followed by one of `PORTS`. */
    private const array NUMBERED = ['COM', 'LPT'];

    /** The port numbers that make a numbered device name, superscripts included. */
    private const array PORTS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', "\u{00b9}", "\u{00b2}", "\u{00b3}"];

    /** The length of a numbered device name before its port. */
    private const int NUMBERED_LENGTH = 3;

    private function __construct() {}

    /**
     * Whether Windows can't create the file `name` (`/`-separated): a character it doesn't allow, a trailing dot or
     * space, or a reserved device name in one of its segments.
     */
    public static function refused(string $name): bool
    {
        foreach (explode('/', $name) as $segment) {
            if (self::forbiddenCharacter($segment) || str_ends_with($segment, '.') || str_ends_with($segment, ' ')) {
                return true;
            }
            if (self::reserved($segment)) {
                return true;
            }
        }

        return false;
    }

    /** Whether `segment` holds a character Windows doesn't allow, or a control character. */
    private static function forbiddenCharacter(string $segment): bool
    {
        $length = strlen($segment);
        for ($index = 0; $index < $length; $index++) {
            $character = $segment[$index];
            if (str_contains(self::FORBIDDEN, $character) || ord($character) < self::FIRST_ALLOWED) {
                return true;
            }
        }

        return false;
    }

    /** Whether `segment`'s stem, its part before the first dot, is a device name Windows reserves. */
    private static function reserved(string $segment): bool
    {
        $stem = strtoupper(rtrim(explode('.', $segment, 2)[0], ' '));
        if (in_array($stem, self::RESERVED, true)) {
            return true;
        }

        return in_array(substr($stem, 0, self::NUMBERED_LENGTH), self::NUMBERED, true)
            && in_array(substr($stem, self::NUMBERED_LENGTH), self::PORTS, true);
    }
}
