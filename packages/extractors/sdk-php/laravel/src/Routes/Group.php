<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/**
 * The attributes a group gives the routes in it: `Route::prefix('admin')->name('admin.')->middleware('auth')`, or
 * `Route::group(['prefix' => 'admin', ...])`, merged as Laravel's `RouteGroup::merge` merges them.
 */
final class Group
{
    /**
     * @param string $prefix without leading or trailing slashes
     * @param string $name the name prefix (`as`), joined to each route's name as written: `admin.` and `users.index`
     * @param list<string> $middleware
     * @param list<string> $withoutMiddleware
     * @param array<string, string> $wheres each parameter's pattern
     * @param list<string> $conditions the conditions it is declared under, as written: `if (app()->isLocal())`
     */
    public function __construct(
        public string $prefix = '',
        public string $name = '',
        public array $middleware = [],
        public array $withoutMiddleware = [],
        public ?string $controller = null,
        public ?string $namespace = null,
        public ?string $domain = null,
        public array $wheres = [],
        public ?bool $scopeBindings = null,
        public array $conditions = [],
    ) {}

    /** `old` and `new` joined with one slash, without leading or trailing ones. */
    public static function joinPaths(string $old, string $new): string
    {
        $old = trim($old, '/');
        $new = trim($new, '/');
        if ($old === '') {
            return $new;
        } elseif ($new === '') {
            return $old;
        }

        return "{$old}/{$new}";
    }

    /** This group with `new`'s attributes nested inside it. */
    public function merge(self $new): self
    {
        return new self(
            self::joinPaths($this->prefix, $new->prefix),
            $this->name . $new->name,
            [...$this->middleware, ...$new->middleware],
            [...$this->withoutMiddleware, ...$new->withoutMiddleware],
            $new->controller ?? $this->controller,
            $this->mergedNamespace($new->namespace),
            $new->domain ?? $this->domain,
            array_replace($this->wheres, $new->wheres),
            $new->scopeBindings ?? $this->scopeBindings,
            [...$this->conditions, ...$new->conditions],
        );
    }

    /** The namespace a nested group's `new` namespace makes: absolute, under this one's, or this one's when it has none. */
    private function mergedNamespace(?string $new): ?string
    {
        if ($new === null) {
            return $this->namespace;
        } elseif (str_starts_with($new, '\\')) {
            return ltrim($new, '\\');
        } elseif ($this->namespace !== null) {
            return rtrim($this->namespace, '\\') . '\\' . trim($new, '\\');
        }

        return $new;
    }
}
