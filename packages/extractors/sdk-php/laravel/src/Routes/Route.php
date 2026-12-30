<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** A route: its verbs and path, what it runs, and what it is declared with. */
final class Route
{
    /**
     * Its modifiers whose values can't be read without running the application, each as written:
     * `where('song', config('routes.song'))`, `middleware(Arr::wrap($features[$endpoint] ?? []))`.
     *
     * @var list<string>
     */
    public array $computed = [];

    /**
     * Whether its prefix or domain is computed, so where it answers isn't known: it neither replaces a route registered
     * at the path it shows nor is replaced by one.
     */
    public bool $unplaced = false;

    /**
     * @param list<string> $verbs `GET` and `HEAD`, `POST`, ..., or `ANY`
     * @param string $path with a leading slash: `/tickets/{ticket}`
     * @param list<string> $middleware
     * @param list<string> $withoutMiddleware
     * @param array<string, string> $wheres each parameter's pattern
     * @param list<string> $options its other settings, as written: `defaults('status', 302)`, `withTrashed`,
     *     `scopeBindings`, `fallback`
     * @param list<string> $conditions
     */
    public function __construct(
        public array $verbs,
        public string $path,
        public Action $action,
        public ?string $name,
        public array $middleware,
        public array $withoutMiddleware,
        public array $wheres,
        public ?string $domain,
        public array $options,
        public array $conditions,
        public string $source,
        public int $line,
    ) {}

    /**
     * A route at `uri` under `group`.
     *
     * @param list<string> $verbs
     */
    public static function at(array $verbs, string $uri, Action $action, Group $group, string $source, int $line): self
    {
        $options = [];
        if ($group->scopeBindings !== null) {
            $options[] = $group->scopeBindings ? 'scopeBindings' : 'withoutScopedBindings';
        }

        // `RouteGroup::merge` puts the group's `as` in the route's action, which `getName()` returns: a route without a
        // name of its own in `Route::name('admin.')` is named `admin.`, as `route:list` shows it.
        return new self(
            $verbs,
            '/' . Group::joinPaths($group->prefix, $uri),
            $action,
            $group->name === '' ? null : $group->name,
            $group->middleware,
            $group->withoutMiddleware,
            $group->wheres,
            $group->domain,
            $options,
            $group->conditions,
            $source,
            $line,
        );
    }

    /** Appends to its name, as `->name()` does. */
    public function addName(string $name): void
    {
        $this->name = ($this->name ?? '') . $name;
    }

    /**
     * The parameters its path declares, without `?` or a binding field: `ticket` for `{ticket:slug?}`.
     *
     * @return list<string>
     */
    public function parameters(): array
    {
        $parameters = [];
        $rest = $this->path;
        while (($start = strpos($rest, '{')) !== false) {
            $end = strpos($rest, '}', $start);
            if ($end === false) {
                break;
            }
            $inner = rtrim(substr($rest, $start + 1, $end - $start - 1), '?');
            $parameters[] = explode(':', $inner)[0];
            $rest = substr($rest, $end + 1);
        }

        return $parameters;
    }

    /**
     * Its constraints in order of parameter, as text: each parameter and its pattern.
     *
     * @return list<array{string, string}>
     */
    public function constraints(): array
    {
        return Constraints::sorted($this->wheres);
    }
}
