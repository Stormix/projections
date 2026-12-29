<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\FunctionNode;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\Names;

/**
 * What a file is read in: its path and source, its names, the variables bound to literals, and, in a class, its
 * properties and methods.
 *
 * @internal
 */
final class Env
{
    /**
     * @param array<string, Literal> $variables
     * @param array<string, Literal> $properties
     * @param array<string, FunctionNode> $methods by lowercase name
     */
    public function __construct(
        public string $path,
        public string $source,
        public Names $names,
        public array $variables = [],
        public array $properties = [],
        public array $methods = [],
    ) {}

    /** An expression's source, its whitespace collapsed, cut short when long. */
    public function text(Expr $expr): string
    {
        return Router::quote(substr($this->source, $expr->start, max(0, $expr->end - $expr->start)));
    }

    /** The source of `expr`, as written. */
    public function written(Expr $expr): string
    {
        return substr($this->source, $expr->start, max(0, $expr->end - $expr->start));
    }

    /** The repository-relative directory of the file, which `__DIR__` is. */
    public function directory(): string
    {
        $slash = strrpos($this->path, '/');

        return $slash === false ? '' : substr($this->path, 0, $slash);
    }
}
