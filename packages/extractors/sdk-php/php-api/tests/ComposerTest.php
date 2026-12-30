<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\PhpApi\Composer;
use GitHubNext\Projections\PhpApi\JsonReader;

/** What a package's `composer.json` ships: the files its `autoload` names, less tests, development paths and exclusions. */
final class ComposerTest
{
    /** @return list<string> */
    private static function sources(string $manifest, array $files): array
    {
        sort($files, SORT_STRING);

        return Composer::sources(Composer::manifest($manifest), 'pkg', $files);
    }

    public function testSourcesFollowAutoloadAndLeaveOutTestsDevelopmentAndExclusions(): void
    {
        $manifest = <<<'JSON'
            {
                "autoload": {
                    "psr-4": {"Acme\\": "src/", "Acme\\Extra\\": ["lib", "./more/"]},
                    "classmap": ["legacy/Old.php"],
                    "files": ["src/helpers.php", "missing.php"],
                    "exclude-from-classmap": ["src/Fixtures/", "src/*/Stubs", "legacy/Old.php"]
                },
                "autoload-dev": {"psr-4": {"Acme\\Tests\\": "src/Testing/Suite"}}
            }
            JSON;
        Assert::same(
            ['pkg/lib/Extra.php', 'pkg/src/FixturesKit.php', 'pkg/src/Ledger.php', 'pkg/src/Testing/Fake.php', 'pkg/src/helpers.php'],
            self::sources($manifest, [
                'pkg/src/Ledger.php', 'pkg/src/helpers.php', 'pkg/src/tests/LedgerTest.php', 'pkg/src/Fixtures/Sample.php',
                'pkg/src/FixturesKit.php', 'pkg/src/Testing/Stubs/Clock.php', 'pkg/src/Testing/Suite/Case.php', 'pkg/src/Testing/Fake.php',
                'pkg/src/README.md', 'pkg/lib/Extra.php', 'pkg/more/vendor/dep/X.php', 'pkg/legacy/Old.php', 'pkg/tests/LedgerTest.php',
            ]),
        );
    }

    public function testAnAnchoredExclusionAndAWildcardClassmapAreFollowed(): void
    {
        $manifest = '{"autoload": {"classmap": ["src/addons/*/lib/", "src/Core.php"], "exclude-from-classmap": ["/src/addons/beta/"]}}';
        Assert::same(
            ['pkg/src/Core.php', 'pkg/src/addons/alpha/lib/Alpha.php'],
            self::sources($manifest, [
                'pkg/src/Core.php', 'pkg/src/addons/alpha/lib/Alpha.php', 'pkg/src/addons/alpha/lib/tests/AlphaTest.php',
                'pkg/src/addons/beta/lib/Beta.php', 'pkg/src/addons/gamma/Gamma.php', 'pkg/src/addons/lib/Stray.php',
            ]),
        );
        Assert::same([true, true, false], [Composer::wildcard('*-kit', 'ledger-kit'), Composer::wildcard('a*c*e', 'abcde'), Composer::wildcard('a*c', 'abd')]);
    }

    public function testTheSourceRootsLeaveOutOneInsideAnother(): void
    {
        $manifest = Composer::manifest('{"autoload": {"psr-4": {"A\\\\": "src/", "B\\\\": "src/b"}, "classmap": ["lib"]}}');
        Assert::same(['pkg/lib', 'pkg/src'], Composer::sourceRoots($manifest, 'pkg'));
    }

    public function testAManifestsIntegersAreIntegersWithin64BitsAndFloatsPastThem(): void
    {
        Assert::same(
            [0, -0.0, 12, PHP_INT_MAX, PHP_INT_MIN, 9223372036854775808.0, -9223372036854775809.0, 1.5],
            JsonReader::read('[0, -0, 12, 9223372036854775807, -9223372036854775808, 9223372036854775808, -9223372036854775809, 1.5]'),
        );
    }
}
