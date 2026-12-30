<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** The namespace a file declares and the classes it imports, which resolve the names it writes. */
final class Names
{
    /**
     * @param array<string, string> $imports each import's alias, lowercased as PHP compares them, and the class it names
     */
    public function __construct(public string $namespace = '', public array $imports = []) {}

    /**
     * The namespace and imports of a file's top-level statements (or the first namespace block's).
     *
     * @param list<Stmt> $statements
     */
    public static function of(array $statements): self
    {
        $names = new self();
        foreach ($statements as $statement) {
            if ($statement->kind === StmtKind::NamespaceDeclaration) {
                $names->namespace = ltrim((string) $statement->name, '\\');
                if ($statement->body !== null) {
                    foreach (self::of($statement->body)->imports as $alias => $name) {
                        $names->imports[$alias] = $name;
                    }
                }
            } elseif ($statement->kind === StmtKind::Use) {
                foreach ($statement->imports as [$name, $alias]) {
                    $names->imports[strtolower($alias)] = $name;
                }
            }
        }

        return $names;
    }

    /**
     * The fully qualified class a name written in the file means, without a leading `\`: an import's, the file's
     * namespace's, or the global one's. `self`, `static` and `parent` stay as they are.
     */
    public function resolve(string $name): string
    {
        if (str_starts_with($name, '\\')) {
            return substr($name, 1);
        } elseif (in_array(strtolower($name), ['self', 'static', 'parent'], true)) {
            return $name;
        } elseif (str_starts_with($name, 'namespace\\')) {
            return $this->qualify(substr($name, strlen('namespace\\')));
        }
        $split = strpos($name, '\\');
        $first = $split === false ? $name : substr($name, 0, $split);
        $import = $this->imports[strtolower($first)] ?? null;
        if ($import !== null && $split !== false) {
            return $import . '\\' . substr($name, $split + 1);
        } elseif ($import !== null) {
            return $import;
        }

        return $this->qualify($name);
    }

    private function qualify(string $name): string
    {
        return $this->namespace === '' ? $name : "{$this->namespace}\\{$name}";
    }

    /**
     * Whether `name` resolves to `class` or is its short name with nothing imported under it (a facade's alias:
     * `Route` is `Illuminate\Support\Facades\Route` with or without its import).
     */
    public function is(string $name, string $class): bool
    {
        if (strcasecmp($this->resolve($name), $class) === 0) {
            return true;
        }
        $short = Parser::lastSegment($class);

        return strcasecmp(ltrim($name, '\\'), $short) === 0 && !isset($this->imports[strtolower($short)]);
    }
}
