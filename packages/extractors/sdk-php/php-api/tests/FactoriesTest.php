<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\PhpApi\Options;
use GitHubNext\Projections\PhpApi\PublicApi;

require_once __DIR__ . '/Requests.php';

/**
 * The factories work as their inputs do: a stage made by hand reads what the definition's inputs would have it read,
 * and each stage keeps the part of the options it was made with.
 */
final class FactoriesTest
{
    /** A package in `packages/shop` with two namespaces. */
    private static function package(): string
    {
        return Requests::package([
            'packages/shop/composer.json' => '{"name": "acme/shop", "autoload": {"psr-4": {"Acme\\\\Shop\\\\": "src/"}}}',
            'packages/shop/src/Cart.php' => "<?php\nnamespace Acme\\Shop;\n\nfinal class Cart {}\n",
            'packages/shop/src/Admin/Report.php' => "<?php\nnamespace Acme\\Shop\\Admin;\n\nfinal class Report {}\n",
        ]);
    }

    private static function extraction(string $root, Pipeline $pipeline): string
    {
        return Json::encode(Requests::extract($root, [], static fn (): Pipeline => $pipeline)[0]);
    }

    /** What the definition's inputs fail with, read into options. */
    private static function inputFailure(array $inputs): string
    {
        return Requests::failure(Requests::package(['composer.json' => '{}']), $inputs);
    }

    public function testTheManifestStageNormalizesItsRootAsInputsRootIs(): void
    {
        $root = self::package();
        $builtIn = self::extraction($root, PublicApi::defaults(new Options('packages/shop')));
        Assert::same(true, str_contains($builtIn, 'php:Acme\\\\Shop\\\\Cart'));
        foreach (['./packages/shop', 'packages/./shop/', 'packages/shop'] as $written) {
            $byHand = new Pipeline(PublicApi::manifest($written), PublicApi::parse(), PublicApi::declarations([]));
            Assert::same($builtIn, self::extraction($root, $byHand), $written);
        }
    }

    public function testTheNamespacesBelongToTheDeclarationsStageSoReplacingTheManifestKeepsThem(): void
    {
        $root = self::package();
        $options = new Options('packages/shop', ['Acme\\Shop\\Admin']);
        $builtIn = self::extraction($root, PublicApi::defaults($options));
        Assert::same([true, false], [str_contains($builtIn, 'php:Acme\\\\Shop\\\\Admin\\\\Report'), str_contains($builtIn, 'php:Acme\\\\Shop\\\\Cart')]);
        $replaced = PublicApi::defaults($options)->replace(PublicApi::STAGE_MANIFEST, PublicApi::manifest('./packages/shop'));
        Assert::same($builtIn, self::extraction($root, $replaced));
    }

    public function testTheManifestStageRejectsWhatInputsRootRejects(): void
    {
        $root = self::package();
        foreach (['', ' ', '../elsewhere', "apps/\0ledger"] as $written) {
            $byHand = new Pipeline(PublicApi::manifest($written), PublicApi::parse(), PublicApi::declarations([]));
            $failure = Requests::failure($root, [], static fn (): Pipeline => $byHand);
            Assert::same(self::inputFailure(['root' => $written]), $failure, json_encode($written));
        }
    }

    public function testTheDeclarationsStageChecksItsNamespacesAsInputsNamespacesIs(): void
    {
        foreach ([self::package(), Requests::package([])] as $root) {
            foreach ([['Bad-Name'], [''], ['Acme\\Shop', 'Bad-Name', ' '], ['\\']] as $namespaces) {
                $byHand = new Pipeline(PublicApi::manifest('.'), PublicApi::parse(), PublicApi::declarations($namespaces));
                $failure = Requests::failure($root, [], static fn (): Pipeline => $byHand);
                Assert::same(self::inputFailure(['namespaces' => $namespaces]), $failure, json_encode($namespaces));
            }
        }
    }

    public function testInvalidInputsFailInTheBuiltInsWords(): void
    {
        Assert::same(
            "inputs.root isn't a directory in the repository: set it to the package's directory, relative to the repository's root. First: inputs.root must be a directory relative to the project: Path must stay within the repository: ../v2",
            self::inputFailure(['root' => '../v2']),
        );
        Assert::same(
            "inputs.namespaces doesn't name PHP namespaces: set it to the namespaces to show, such as Acme\\Ledger. First: inputs.namespaces must be an array",
            self::inputFailure(['namespaces' => 'Acme']),
        );
        Assert::same(
            "inputs.namespaces doesn't name PHP namespaces: set it to the namespaces to show, such as Acme\\Ledger. First: inputs.namespaces names PHP namespaces such as `Acme\\Ledger`, not \"\\\\\"",
            self::inputFailure(['namespaces' => ['\\']]),
        );
    }
}
