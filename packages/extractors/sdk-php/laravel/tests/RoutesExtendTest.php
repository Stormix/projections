<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;
use GitHubNext\Projections\Laravel\Routes\Options;
use GitHubNext\Projections\Laravel\Routes\Route;
use GitHubNext\Projections\Laravel\Routes\Routing;

require_once __DIR__ . '/RouteRequests.php';

/**
 * The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's routing conventions composed on
 * top of the built-in's default composition, through the public library alone, without changing the built-in. Its
 * macros are the example the README's "Extending" section shows.
 */
final class RoutesExtendTest
{
    private const string WEB = <<<'PHP'
        <?php

        use App\Http\Controllers\PageController;
        use App\Http\Controllers\InvoiceController;
        use Illuminate\Support\Facades\Route;

        Route::get('/', [PageController::class, 'home'])->name('home');
        Route::healthCheck();

        Route::middleware('auth')->group(function () {
            Route::tenantResource('invoices', InvoiceController::class);
            Route::get('/_debug/routes', [PageController::class, 'routes']);
        });

        PHP;

    /**
     * The team's macros: `Route::healthCheck()` is the health route every service has, and
     * `Route::tenantResource($name, $controller)` an API resource under the tenant's prefix, through its middleware.
     */
    private static function macros(): Macros
    {
        return (new Macros())
            ->define('healthCheck', new Macro(static fn (): string => "Route::get('/up', \\App\\Http\\Controllers\\HealthController::class)->name('health');"))
            ->define('tenantResource', new Macro(static function (MacroCall $call): string {
                $name = $call->argument(0, 'name');
                $controller = $call->argument(1, 'controller');
                if ($name === null || $controller === null) {
                    throw new CannotExpandException('tenantResource takes a name and a controller');
                }

                return "Route::prefix('t/{tenant}')->middleware('tenant')->apiResource({$name}, {$controller})->only(['index', 'show']);";
            }));
    }

    /** The team's routes under `/_debug` are local tooling, not its API. */
    private static function withoutDebug(): Stage
    {
        return new Stage('without-debug', static function (Routing $routing): void {
            foreach ($routing->applications as $application) {
                $application->routes = array_values(array_filter($application->routes, static fn (Route $route): bool => !str_starts_with($route->path, '/_debug/')));
            }
        });
    }

    /** The conventions on top of the built-in: its read stage made with the team's macros, and a stage after it. */
    private static function compose(Options $options, ?Macros $macros = null): Pipeline
    {
        return LaravelRoutes::defaults($options)
            ->replace(LaravelRoutes::STAGE_READ, LaravelRoutes::read($macros ?? self::macros()))
            ->after(LaravelRoutes::STAGE_READ, self::withoutDebug());
    }

    public function testATeamsRoutingConventionsComposeOnTheDefault(): void
    {
        $builtIn = RouteRequests::web(self::WEB);
        $extended = RouteRequests::web(self::WEB, self::compose(...));

        // The built-in can't know the macros: both calls are unresolved, and the debug route is listed.
        Assert::same(2, count(RouteRequests::unresolved($builtIn)));
        Assert::same(true, isset($builtIn['route:/_debug/routes GET|HEAD']));
        Assert::same([], RouteRequests::unresolved($extended));
        Assert::same(false, isset($extended['route:/_debug/routes GET|HEAD']));

        $health = $extended['route:/up GET|HEAD'];
        Assert::same('App\\Http\\Controllers\\HealthController as health middleware [web]', $health->data->signature);
        Assert::same(8, $health->evidence[0]->location->line);
        $invoices = $extended['route:/t/{tenant}/invoices/{invoice} GET|HEAD'];
        Assert::same('App\\Http\\Controllers\\InvoiceController@show as invoices.show middleware [web, auth, tenant]', $invoices->data->signature);
        Assert::same(true, isset($extended['route:/t/{tenant}/invoices GET|HEAD']));
        Assert::same(false, isset($extended['route:/t/{tenant}/invoices POST']));

        // Everything else the built-in draws is there, as the built-in draws it.
        foreach ($builtIn as $id => $entity) {
            if (!str_starts_with($id, 'unresolved:') && $id !== 'route:/_debug/routes GET|HEAD') {
                Assert::same(json_encode($entity), json_encode($extended[$id] ?? null), $id);
            }
        }
    }

    public function testAMacroThatCantExpandIsListedAtItsCall(): void
    {
        $web = "<?php\nRoute::healthCheck();\nRoute::tenantResource('invoices');\nRoute::healthCheck()->name('up');\nRoute::broken();\n";
        $broken = self::macros()->define('broken', new Macro(static fn (): string => "Route::get('/a', "));
        $extended = RouteRequests::web($web, static fn (Options $options): Pipeline => self::compose($options, $broken));
        $reasons = RouteRequests::unresolved($extended);
        Assert::same(true, in_array([3, 'tenantResource takes a name and a controller'], $reasons, true), json_encode($reasons));
        Assert::same(true, in_array([4, 'calls a method on what a macro declares'], $reasons, true), json_encode($reasons));
        // PHP the reader can't parse is listed, at the call, with why.
        Assert::same(true, in_array([5, 'unexpected end of file'], $reasons, true), json_encode($reasons));
        Assert::same(true, isset($extended['route:/up GET|HEAD']));
    }

    public function testAMacroWhosePhpCantBeReadIsListedAtItsCallWithWhy(): void
    {
        $unterminated = (new Macros())->define('unterminated', new Macro(static fn (): string => "Route::get('/a"));
        $extended = RouteRequests::web("<?php\n\nRoute::unterminated();\n", static fn (Options $options): Pipeline => self::compose($options, $unterminated));
        Assert::same([[3, "its macro's PHP Projections can't read: routes/web.php:2: unterminated string"]], RouteRequests::unresolved($extended));
    }

    public function testAMacroThatExpandsToItselfStops(): void
    {
        $itself = (new Macros())->define('itself', new Macro(static fn (): string => "Route::get('/again', X::class);\nRoute::itself();"));
        $extended = RouteRequests::web("<?php\nRoute::itself();\n", static fn (Options $options): Pipeline => self::compose($options, $itself));
        Assert::same([[2, 'the macro expands to itself']], array_values(array_unique(RouteRequests::unresolved($extended), SORT_REGULAR)));
        Assert::same(true, isset($extended['route:/again GET|HEAD']));
    }

    public function testAMacrosArgumentsBindByNameAsPhpBindsThem(): void
    {
        $web = "<?php\nRoute::tenantResource(controller: \\App\\Http\\Controllers\\InvoiceController::class, name: 'invoices');\nRoute::tenantResource(...\$resource);\n";
        $extended = RouteRequests::web($web, self::compose(...));
        Assert::same('App\\Http\\Controllers\\InvoiceController@index as invoices.index middleware [web, tenant]', $extended['route:/t/{tenant}/invoices GET|HEAD']->data->signature);
        Assert::same([[3, "spreads its arguments, so its macro can't tell which is which"]], RouteRequests::unresolved($extended));
    }

    public function testAMacroIsGivenEachArgumentAsWrittenNamedAndRead(): void
    {
        $calls = [];
        $seen = (new Macros())->define('seen', new Macro(static function (MacroCall $call) use (&$calls): string {
            $calls[] = $call;

            return '';
        }));
        RouteRequests::web("<?php\n\$prefix = 'v1';\nRoute::seen('a' . \$prefix, [1, 2], name: config('x'));\n", static fn (Options $options): Pipeline => self::compose($options, $seen));
        Assert::same(1, count($calls));
        Assert::same(['seen', ["'a' . \$prefix", '[1, 2]', "config('x')"], [null, null, 'name']], [$calls[0]->name, $calls[0]->arguments, $calls[0]->names]);
        Assert::same(['av1', null, null], [$calls[0]->text(0, 'first'), $calls[0]->text(1, 'second'), $calls[0]->text(2, 'name')]);
        Assert::same("config('x')", $calls[0]->argument(5, 'name'));
    }

    public function testACompositionNamingAStageItLacksFailsNamingItsStages(): void
    {
        $error = Assert::throws(\InvalidArgumentException::class, '…', static fn () => LaravelRoutes::defaults(new Options())->after('routes', new Stage('mine', static fn () => null)));
        $stages = 'laravel-routes/applications, laravel-routes/read, laravel-routes/entities';
        Assert::same(true, str_contains($error->getMessage(), 'a stage after `routes`') && str_contains($error->getMessage(), $stages), $error->getMessage());
        $error = Assert::throws(\InvalidArgumentException::class, '…', static fn () => LaravelRoutes::defaults(new Options())->replace('nope', new Stage('mine', static fn () => null)));
        Assert::same(true, str_contains($error->getMessage(), "a stage in place of `nope`, which it doesn't have"), $error->getMessage());
    }

    public function testARouteReadsAsItsSignature(): void
    {
        $home = RouteRequests::web(self::WEB)['route:/ GET|HEAD'];
        Assert::same('App\\Http\\Controllers\\PageController@home as home middleware [web]', $home->data->signature);
    }
}
