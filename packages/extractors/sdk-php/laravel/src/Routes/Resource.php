<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** `Route::resource`, `apiResource`, `singleton` or `apiSingleton`, with its options and modifiers. */
final class Resource
{
    /** How its routes are named. */
    public ResourceNames $names;

    /**
     * @param string $name as written: `photos`, `photos.comments` (nested) or `admin/photos` (prefixed)
     * @param ?list<string> $only
     * @param list<string> $except
     * @param array<array-key, string> $parameters route parameters by resource name: `parameters(['photos' => 'image'])`
     * @param array<array-key, string> $scoped binding fields by parameter: `scoped(['comment' => 'slug'])`
     * @param list<string> $middleware
     * @param list<string> $withoutMiddleware
     * @param list<array{list<string>, list<string>}> $middlewareFor
     *     `middlewareFor(['create', 'store'], 'can:create,App\Models\Ticket')`
     * @param list<array{list<string>, list<string>}> $withoutMiddlewareFor `withoutMiddlewareFor(['index', 'show'],
     *     'auth')`: middleware those actions' routes go without
     * @param array<array-key, string> $wheres
     * @param list<string> $options
     */
    public function __construct(
        public string $name,
        public string $controller,
        public bool $api = false,
        public bool $singleton = false,
        public ?array $only = null,
        public array $except = [],
        ?ResourceNames $names = null,
        public array $parameters = [],
        public array $scoped = [],
        public bool $shallow = false,
        public bool $creatable = false,
        public bool $destroyable = false,
        public array $middleware = [],
        public array $withoutMiddleware = [],
        public array $middlewareFor = [],
        public array $withoutMiddlewareFor = [],
        public array $wheres = [],
        public array $options = [],
    ) {
        $this->names = $names ?? ResourceNames::default();
    }
}
