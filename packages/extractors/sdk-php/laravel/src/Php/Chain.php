<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * Fluent method chains and their arguments, as Laravel's builders are called: `Route::middleware('auth')->prefix('admin')
 * ->group(...)` and `$table->string('email')->nullable()->unique()`. A chain is its root (a class, a variable or a
 * function, by `rootKind`, its `root` name or `rootExpr`) and its calls, first to last.
 */
final readonly class Chain
{
    /** @param list<Link> $links */
    public function __construct(public RootKind $rootKind, public ?string $root, public ?Expr $rootExpr, public array $links) {}

    /**
     * `expr` as a chain of calls: `A::b()->c()->d()` is `A`, statically, then `b`, `c` and `d`. Null unless it ends in a
     * call, or when a call's callee is computed.
     */
    public static function of(Expr $expr): ?self
    {
        $links = [];
        $at = $expr;
        while (true) {
            if ($at->kind !== ExprKind::Call || $at->callee === null) {
                [$kind, $name, $rootExpr] = $at->kind === ExprKind::Variable ? [RootKind::Variable, $at->value, null] : [RootKind::Other, null, $at];
                break;
            }
            $callee = $at->callee;
            if ($callee->kind === CalleeKind::Method && $callee->receiver !== null) {
                $links[] = new Link((string) $callee->name, $at->args, $at);
                $at = $callee->receiver;
            } elseif ($callee->kind === CalleeKind::Static && $callee->class !== null) {
                $links[] = new Link((string) $callee->name, $at->args, $at);
                $class = $callee->class;
                [$kind, $name, $rootExpr] = $class->kind === ExprKind::Name ? [RootKind::Static, $class->value, null] : [RootKind::Other, null, $class];
                break;
            } elseif ($callee->kind === CalleeKind::Function) {
                $links[] = new Link((string) $callee->name, $at->args, $at);
                [$kind, $name, $rootExpr] = [RootKind::Function, $callee->name, null];
                break;
            } else {
                return null;
            }
        }
        if ($links === []) {
            return null;
        }

        return new self($kind, $name, $rootExpr, array_reverse($links));
    }

    /**
     * `args` bound to `params` as PHP binds them: positional arguments in order, then named ones by name. Null when an
     * argument is spread (`...$columns`) or names no parameter.
     *
     * @param list<Arg> $args
     * @param list<string> $params
     *
     * @return list<?Expr>|null
     */
    public static function bind(array $args, array $params): ?array
    {
        $bound = array_fill(0, count($params), null);
        $position = 0;
        foreach ($args as $arg) {
            if ($arg->spread) {
                return null;
            }
            if ($arg->name !== null) {
                $index = array_search($arg->name, $params, true);
                if ($index === false) {
                    return null;
                }
            } else {
                $index = $position++;
                if ($index >= count($params)) {
                    return null;
                }
            }
            $bound[$index] = $arg->value;
        }

        return $bound;
    }

    /** Whether the chain starts from the variable `name`. */
    public function fromVariable(string $name): bool
    {
        return $this->rootKind === RootKind::Variable && $this->root === $name;
    }
}
