<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;
use GitHubNext\Projections\Laravel\Schema\Options;

require_once __DIR__ . '/Requests.php';

/**
 * The files stage works as its inputs do: it rejects what the definition's inputs reject, before it reads anything,
 * and reads the application, migrations and dump it's given as the definition's are read.
 */
final class FactoriesTest
{
    private const string USERS = "<?php\n\nuse Illuminate\\Database\\Migrations\\Migration;\nuse Illuminate\\Database\\Schema\\Blueprint;\nuse Illuminate\\Support\\Facades\\Schema;\n\nreturn new class extends Migration {\n    public function up(): void\n    {\n        Schema::create('users', function (Blueprint \$table) {\n            \$table->id();\n            \$table->string('email')->unique();\n        });\n    }\n};\n";

    private const string DUMP = "CREATE TABLE `teams` (\n  `id` bigint unsigned NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (`id`)\n);\n";

    /** An application in `site/`, with a migration of its own, one in `modules/billing` and a schema dump. */
    private static function site(): string
    {
        return Requests::repository([
            'site/composer.json' => '{"require": {"laravel/framework": "^11.0"}}',
            'site/database/migrations/2024_01_01_000000_create_users_table.php' => self::USERS,
            'site/modules/billing/2024_02_01_000000_create_invoices_table.php' => str_replace("'users'", "'invoices'", self::USERS),
            'site/database/schema/mysql-schema.sql' => self::DUMP,
        ]);
    }

    /** @param list<string> $paths */
    private static function byHand(?string $application, array $paths, ?string $dump): callable
    {
        return static fn (): Pipeline => LaravelSchema::defaults(new Options())->replace(LaravelSchema::STAGE_FILES, LaravelSchema::files($application, $paths, $dump));
    }

    public function testTheFilesStageRejectsWhatTheInputsRejectBeforeReadingAnything(): void
    {
        $empty = Requests::repository([]);
        $cases = [
            ['', [], null, ['application' => '']],
            [' ', [], null, ['application' => ' ']],
            [null, [''], null, ['paths' => '']],
            [null, ['modules', ' '], null, ['paths' => ['modules', ' ']]],
            [null, [], '', ['dump' => '']],
            [null, [''], '', ['paths' => [''], 'dump' => '']],
        ];
        foreach ($cases as [$application, $paths, $dump, $inputs]) {
            $input = Requests::failure($empty, $inputs);
            // A revision without an application is checked too.
            Assert::same($input, Requests::failure($empty, [], self::byHand($application, $paths, $dump)), json_encode($inputs));
        }
    }

    public function testTheFilesStageReadsWhatItIsGivenAsTheInputsAreRead(): void
    {
        $root = self::site();
        $cases = [
            ['application' => './site/', 'paths' => 'site/modules/billing/'],
            ['application' => 'site', 'dump' => 'site/database/schema/mysql-schema.sql'],
            ['application' => 'site', 'dump' => './missing.sql'],
            ['paths' => ['site/modules/billing']],
            [],
        ];
        foreach ($cases as $inputs) {
            $declared = Requests::extract($root, $inputs);
            $given = Options::read((object) ['inputs' => (object) $inputs]);
            $made = Requests::extract($root, [], self::byHand($given->application, $given->paths, $given->dump));
            Assert::same(json_encode($declared), json_encode($made), json_encode($inputs));
        }
    }

    public function testInputsAreReadOnceAndFailAsTheBuiltInDoes(): void
    {
        $options = Options::read((object) ['inputs' => (object) ['application' => 'apps/x', 'paths' => 'mods', 'dump' => 'd.sql']]);
        Assert::same(['apps/x', ['mods'], 'd.sql'], [$options->application, $options->paths, $options->dump]);
        $root = Requests::fixtures('helpdesk/v2');
        Assert::same(
            "inputs.application isn't a directory: set it to the Laravel application's directory, relative to the repository's root. First: inputs.application must be a nonempty string",
            Requests::failure($root, ['application' => 42]),
        );
        Assert::same(
            "inputs.paths doesn't name directories: name the directories of more migrations, relative to the repository's root. First: inputs.paths must be an array",
            Requests::failure($root, ['paths' => (object) []]),
        );
        Assert::same(
            "inputs.dump isn't a file's path: set it to the schema dump to start from, such as database/schema/mysql-schema.sql. First: inputs.dump must be a nonempty string without NULs",
            Requests::failure($root, ['dump' => "a\0b"]),
        );
    }
}
