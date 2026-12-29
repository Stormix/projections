<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;
use GitHubNext\Projections\Laravel\Routes\Options;

require_once __DIR__ . '/RouteRequests.php';

/** The factories work as their inputs do: a stage made by hand reads what the definition's inputs would have it read. */
final class RoutesFactoriesTest
{
    private static function byHand(?string $application, ?Macros $macros = null): callable
    {
        return static fn (): Pipeline => new Pipeline(LaravelRoutes::applications($application), LaravelRoutes::read($macros ?? new Macros()), LaravelRoutes::entities());
    }

    private static function extraction(string $root, callable $compose): string
    {
        return Json::encode(RouteRequests::extract($root, [], $compose));
    }

    public function testTheApplicationsStageNormalizesItsDirectoryAsInputsApplicationIs(): void
    {
        $files = [];
        foreach (['v1', 'v2'] as $application) {
            $files["{$application}/routes/web.php"] = "<?php\n\nuse Illuminate\\Support\\Facades\\Route;\n\nRoute::get('/{$application}', fn () => 'ok');\n";
        }
        $root = Requests::repository($files);
        $builtIn = self::extraction($root, static fn (): Pipeline => LaravelRoutes::defaults(new Options('v2')));
        Assert::same([true, false], [str_contains($builtIn, '/v2'), str_contains($builtIn, '/v1')]);
        foreach (['./v2/', 'v2/', '/v2'] as $application) {
            Assert::same($builtIn, self::extraction($root, self::byHand($application)), $application);
        }
    }

    public function testTheApplicationsStageRejectsWhatInputsApplicationRejects(): void
    {
        $empty = Requests::repository([]);
        foreach (['', ' ', "a\0b"] as $application) {
            $input = RouteRequests::failure($empty, ['application' => $application]);
            Assert::same($input, RouteRequests::failure($empty, [], self::byHand($application)), json_encode($application));
        }
        // It fails in the built-in's own words, the input's problem its first error.
        Assert::same(
            "inputs.application isn't a directory: set it to the Laravel application's directory, relative to the repository's root. First: inputs.application must be a nonempty string without NULs",
            RouteRequests::failure($empty, [], self::byHand('')),
        );
        Assert::same(
            "inputs.application isn't a directory: set it to the Laravel application's directory, relative to the repository's root. First: inputs.application must be a nonempty string",
            RouteRequests::failure($empty, ['application' => 42]),
        );
    }

    public function testTheReadStageReadsWithTheMacrosItWasMadeWith(): void
    {
        $root = Requests::repository(['composer.json' => '{"require": {"laravel/framework": "^11.0"}}', 'routes/web.php' => "<?php\nRoute::healthCheck();\n"]);
        $macros = (new Macros())->define('healthCheck', new Macro(static fn (): string => "Route::get('/up', \\App\\Http\\Controllers\\HealthController::class);"));
        $routes = static fn (\stdClass $extraction): array => array_values(array_filter(array_keys(Requests::entities($extraction)), static fn (string $id): bool => str_starts_with($id, 'route:')));
        Assert::same([], $routes(RouteRequests::extract($root)));
        $byHand = $routes(RouteRequests::extract($root, [], self::byHand(null, $macros)));
        Assert::same(['route:/up GET|HEAD'], $byHand);
        $replaced = $routes(RouteRequests::extract($root, [], static fn (Options $options): Pipeline => LaravelRoutes::defaults($options)->replace(LaravelRoutes::STAGE_READ, LaravelRoutes::read($macros))));
        Assert::same($byHand, $replaced);
    }

    public function testInputsAreReadOnce(): void
    {
        Assert::same('apps/x', Options::read((object) ['inputs' => (object) ['application' => 'apps/x']])->application);
        Assert::same(null, Options::read((object) ['inputs' => (object) []])->application);
        Assert::same(['', '', 'apps/x/', 'apps/x/'], array_map(Options::root(...), ['.', './', './apps/x/', '/apps/x']));
    }
}
