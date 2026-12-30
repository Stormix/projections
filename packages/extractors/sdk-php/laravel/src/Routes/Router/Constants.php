<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\ClassNode;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\MemberKind;
use GitHubNext\Projections\Laravel\Php\Names;
use GitHubNext\Projections\Laravel\Php\Scope;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;

/**
 * Class constants route files write (`Uuid::REGEX`), read from the class's own file in the repository when it declares
 * them as literals: the file the application's `composer.json` PSR-4 autoload maps the class to. Nothing is run, and a
 * constant that isn't a literal there has no value.
 *
 * @internal
 */
trait Constants
{
    /**
     * How deeply `composer.json` may nest before it isn't read, as Rust's `serde_json` reads it: 127 arrays and objects
     * within each other, which `json_decode` counts one more than.
     */
    private const int MANIFEST_DEPTH = 128;

    /** @var array<string, ?Literal> The class constants read so far, by `Class::NAME`. */
    private array $constants = [];

    /** @var ?list<array{string, list<string>}> The application's PSR-4 autoload, once read. */
    private ?array $autoload = null;

    /**
     * The literal value of the constant `name` of the class written `class` in `env`, when the class's file declares it
     * as one.
     */
    private function classConstant(Env $env, string $class, string $name): ?Literal
    {
        if (in_array(strtolower($class), ['self', 'static', 'parent'], true)) {
            return null;
        }
        $class = $env->names->resolve($class);
        $key = "{$class}::{$name}";
        if (array_key_exists($key, $this->constants)) {
            return $this->constants[$key];
        }
        // Composer loads the first mapped file that exists; a constant it doesn't declare as a literal stays computed.
        $found = null;
        foreach ($this->classFiles($class) as $path) {
            $source = $this->source($path);
            if ($source !== null) {
                $found = self::declaredConstant($path, $source, $class, $name);
                break;
            }
        }
        $this->constants[$key] = $found;

        return $found;
    }

    /**
     * The files the application's PSR-4 autoload maps `class` to, the longest namespace prefix first.
     *
     * @return list<string>
     */
    private function classFiles(string $class): array
    {
        $this->autoload ??= $this->readAutoload();
        $files = [];
        foreach ($this->autoload as [$prefix, $directories]) {
            if (!str_starts_with($class, $prefix)) {
                continue;
            }
            // A namespace's segments are the directories under the prefix's.
            $file = str_replace('\\', '/', substr($class, strlen($prefix))) . '.php';
            foreach ($directories as $directory) {
                $path = self::normalize("{$this->root}{$directory}/{$file}");
                if ($path !== null) {
                    $files[] = $path;
                }
            }
        }

        return $files;
    }

    /**
     * The application's `composer.json` `autoload.psr-4` prefixes and their directories, the longest prefix first,
     * prefixes of one length in byte order.
     *
     * @return list<array{string, list<string>}>
     */
    private function readAutoload(): array
    {
        $manifest = $this->source("{$this->root}composer.json");
        if ($manifest === null) {
            return [];
        }
        $read = json_decode(str_starts_with($manifest, "\u{feff}") ? substr($manifest, 3) : $manifest, false, self::MANIFEST_DEPTH);
        $mapping = $read instanceof \stdClass && ($read->autoload ?? null) instanceof \stdClass ? ($read->autoload->{'psr-4'} ?? null) : null;
        if (!$mapping instanceof \stdClass || self::infinite($read)) {
            return [];
        }
        $autoload = [];
        foreach (get_object_vars($mapping) as $prefix => $directories) {
            $listed = is_array($directories) ? array_values(array_filter($directories, 'is_string')) : (is_string($directories) ? [$directories] : []);
            $autoload[] = [ltrim((string) $prefix, '\\'), (string) $prefix, array_map(static fn (string $directory): string => rtrim($directory, '/'), $listed)];
        }
        usort($autoload, static fn (array $a, array $b): int => strcmp($a[1], $b[1]));
        usort($autoload, static fn (array $a, array $b): int => strlen($b[0]) <=> strlen($a[0]));

        return array_map(static fn (array $entry): array => [$entry[0], $entry[2]], $autoload);
    }

    /** Whether a number in `value` is too large for a double, which `serde_json` refuses and PHP reads as infinite. */
    private static function infinite(mixed $value): bool
    {
        if (is_float($value)) {
            return is_infinite($value);
        } elseif (is_array($value) || $value instanceof \stdClass) {
            foreach ((array) $value as $item) {
                if (self::infinite($item)) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * The literal value the file at `path`, holding `source`, declares for the constant `name` of `class`, fully
     * qualified: read in the namespace that declares the class, with that namespace's imports.
     */
    private static function declaredConstant(string $path, string $source, string $class, string $name): ?Literal
    {
        try {
            $statements = Parser::parse($source, $path);
        } catch (SyntaxException) {
            return null;
        }
        $found = self::findClass($statements, Names::of($statements), $class);
        if ($found === null) {
            return null;
        }
        [$names, $declared] = $found;
        foreach ($declared->members as $member) {
            if ($member->kind === MemberKind::Constant && $member->name === $name && $member->value !== null) {
                $slash = strrpos($path, '/');

                return (new Scope($names, [], $slash === false ? '' : substr($path, 0, $slash)))->literal($member->value);
            }
        }

        return null;
    }

    /**
     * The declaration of `class` (fully qualified) among `statements`, and the names it's read with: a `namespace X {
     * ... }` block's own, or, after `namespace X;`, `names` in `X`.
     *
     * @param list<Stmt> $statements
     *
     * @return array{Names, ClassNode}|null
     */
    private static function findClass(array $statements, Names $names, string $class): ?array
    {
        foreach ($statements as $statement) {
            if ($statement->kind === StmtKind::NamespaceDeclaration && $statement->body !== null) {
                $inner = Names::of($statement->body);
                $inner->namespace = ltrim((string) $statement->name, '\\');
                $found = self::findClass($statement->body, $inner, $class);
                if ($found !== null) {
                    return $found;
                }
            } elseif ($statement->kind === StmtKind::NamespaceDeclaration) {
                $names = clone $names;
                $names->namespace = ltrim((string) $statement->name, '\\');
            } elseif ($statement->kind === StmtKind::ClassDeclaration && $statement->class !== null) {
                $short = $statement->class->name ?? '';
                $qualified = $names->namespace === '' ? $short : "{$names->namespace}\\{$short}";
                if ($short !== '' && strcasecmp($qualified, $class) === 0) {
                    return [$names, $statement->class];
                }
            }
        }

        return null;
    }
}
