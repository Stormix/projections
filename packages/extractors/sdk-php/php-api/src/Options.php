<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;

/**
 * The built-in's inputs, read once from the definition (`Options::read`) into what a composition is built from: the
 * only class that reads `inputs`, so each stage gets its part when it's made, never while it runs. The manifest stage
 * takes the root, the declarations stage the namespaces. The default reads the package at the repository's root, every
 * namespace.
 */
final readonly class Options
{
    /**
     * @param string $root `inputs.root` as written: the package's directory, relative to the repository; `.` for its root
     * @param list<string> $namespaces `inputs.namespaces`: the namespaces the API is scoped to; none for every namespace
     */
    public function __construct(
        public string $root = '.',
        public array $namespaces = [],
    ) {}

    /**
     * The built-in's inputs, read from `definition`, failing as the built-in does on an invalid one.
     *
     * @throws ExtractorFailedException an input is invalid
     */
    public static function read(object $definition): self
    {
        $inputs = $definition->inputs ?? null;
        $inputs = $inputs instanceof \stdClass ? $inputs : new \stdClass();
        $root = '.';
        if (property_exists($inputs, 'root')) {
            try {
                $root = self::text($inputs->root, 'inputs.root');
            } catch (InvalidInputException $error) {
                throw self::invalidRoot($error->getMessage());
            }
        }
        self::packageRoot($root);
        $namespaces = [];
        if (property_exists($inputs, 'namespaces')) {
            try {
                if (!is_array($inputs->namespaces)) {
                    throw new InvalidInputException('inputs.namespaces must be an array');
                }
                $namespaces = array_map(static fn (mixed $namespace): string => self::text($namespace, 'inputs.namespaces'), $inputs->namespaces);
            } catch (InvalidInputException $error) {
                throw self::invalidNamespaces($error->getMessage());
            }
        }
        self::checkNamespaces($namespaces);

        return new self($root, $namespaces);
    }

    /**
     * `value`, a nonempty string without NULs, as an input `label` must be.
     *
     * @throws InvalidInputException it isn't
     */
    private static function text(mixed $value, string $label): string
    {
        if (!is_string($value)) {
            throw new InvalidInputException("{$label} must be a nonempty string");
        } elseif (Unicode::trim($value) === '' || str_contains($value, "\0")) {
            throw new InvalidInputException("{$label} must be a nonempty string without NULs");
        }

        return $value;
    }

    /**
     * That `namespaces` are PHP namespaces, as `inputs.namespaces`' must be: each a nonempty string without NULs, then
     * each a namespace such as `Acme\Ledger`. The declarations stage checks them too.
     *
     * @param list<string> $namespaces
     *
     * @throws ExtractorFailedException one isn't
     */
    public static function checkNamespaces(array $namespaces): void
    {
        try {
            foreach ($namespaces as $namespace) {
                self::text($namespace, 'inputs.namespaces');
            }
            foreach ($namespaces as $namespace) {
                $trimmed = trim($namespace, '\\');
                $valid = $trimmed !== '';
                foreach (explode('\\', $trimmed) as $part) {
                    $valid = $valid && self::isIdentifier($part);
                }
                if (!$valid) {
                    throw new InvalidInputException('inputs.namespaces names PHP namespaces such as `Acme\\Ledger`, not ' . Unicode::debugQuoted($namespace));
                }
            }
        } catch (InvalidInputException $error) {
            throw self::invalidNamespaces($error->getMessage());
        }
    }

    /** Whether `name` is a PHP identifier: a letter or underscore, then letters, digits and underscores. */
    public static function isIdentifier(string $name): bool
    {
        return preg_match('/^[\p{Alphabetic}_][\p{Alphabetic}\p{Nd}\p{Nl}\p{No}_]*$/Du', $name) === 1;
    }

    /**
     * The package's directory `root` as a repository path, as `inputs.root` gives it and the manifest stage reads it:
     * `/`-separated, without `.` or empty segments, empty for the repository's root.
     *
     * @throws ExtractorFailedException it isn't a directory in the repository
     */
    public static function packageRoot(string $root): string
    {
        try {
            self::text($root, 'inputs.root');
        } catch (InvalidInputException $error) {
            throw self::invalidRoot($error->getMessage());
        }
        $separators = PHP_OS_FAMILY === 'Windows' ? '~[/\\\\]~' : '~/~';
        $rooted = str_starts_with($root, '/') || (PHP_OS_FAMILY === 'Windows' && (str_starts_with($root, '\\') || ($root[1] ?? null) === ':'));
        $parts = [];
        foreach (preg_split($separators, $root) ?: [] as $part) {
            if ($part === '..' || $rooted) {
                throw self::invalidRoot("inputs.root must be a directory relative to the project: Path must stay within the repository: {$root}");
            } elseif ($part !== '' && $part !== '.') {
                $parts[] = $part;
            }
        }

        return implode('/', $parts);
    }

    /** The failure of an `inputs.root` that doesn't name a directory in the repository, for `why`. */
    private static function invalidRoot(string $why): ExtractorFailedException
    {
        return Extractor::fail(
            "inputs.root isn't a directory in the repository: set it to the package's directory, relative to the repository's root",
            $why,
        );
    }

    /** The failure of an `inputs.namespaces` that doesn't name PHP namespaces, for `why`. */
    private static function invalidNamespaces(string $why): ExtractorFailedException
    {
        return Extractor::fail('inputs.namespaces doesn\'t name PHP namespaces: set it to the namespaces to show, such as Acme\\Ledger', $why);
    }
}
