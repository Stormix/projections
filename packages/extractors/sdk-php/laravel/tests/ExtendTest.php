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
use GitHubNext\Projections\Laravel\Schema\Applied;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;
use GitHubNext\Projections\Laravel\Schema\Options;
use GitHubNext\Projections\Laravel\Schema\Schema;
use GitHubNext\Projections\Laravel\Schema\Table;

require_once __DIR__ . '/Requests.php';

/**
 * The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's schema conventions composed on
 * top of the built-in's default composition, through the public library alone, without changing the built-in. Its
 * macros and stage are the example the README's "Extending" section shows.
 */
final class ExtendTest
{
    private const string LARAVEL = '{"require": {"laravel/framework": "^11.0"}}';

    private const string USERS = <<<'PHP'
        <?php

        use Illuminate\Database\Migrations\Migration;
        use Illuminate\Database\Schema\Blueprint;
        use Illuminate\Support\Facades\Schema;

        return new class extends Migration {
            public function up(): void
            {
                Schema::create('users', function (Blueprint $table) {
                    $table->id();
                    $table->string('email')->unique();
                });
            }
        };

        PHP;

    private const string INVOICES = <<<'PHP'
        <?php

        use Illuminate\Database\Migrations\Migration;
        use Illuminate\Database\Schema\Blueprint;
        use Illuminate\Support\Facades\Schema;

        return new class extends Migration {
            public function up(): void
            {
                Schema::create('invoices', function (Blueprint $table) {
                    $table->id();
                    $table->money('total');
                    $table->auditColumns();
                });
                Schema::create('telescope_entries', function (Blueprint $table) {
                    $table->id();
                });
            }
        };

        PHP;

    /**
     * The team's macros: `$table->auditColumns()` records who created and last changed a row, and
     * `$table->money($name)` is an amount in the team's precision, never negative.
     */
    private static function macros(): Macros
    {
        return (new Macros())
            ->define('auditColumns', new Macro(static fn (): string => "\$table->foreignId('created_by')->nullable()->constrained('users');\n"
                . "\$table->foreignId('updated_by')->nullable()->constrained('users');"))
            ->define('money', new Macro(static function (MacroCall $call): string {
                $name = $call->text(0, 'name') ?? throw new CannotExpandException("money takes the column's name");

                return "\$table->decimal('{$name}', 12, 2)->unsigned();";
            }));
    }

    /** The team's tooling tables (Laravel Telescope's) aren't its schema. */
    private static function withoutTooling(): Stage
    {
        return new Stage('without-tooling', static function (Schema $schema): void {
            foreach ($schema->states as $applied) {
                $applied->state->tables = array_values(array_filter($applied->state->tables, static fn (Table $table): bool => !str_starts_with($table->name, 'telescope_')));
            }
        });
    }

    /** The conventions on top of the built-in: its apply stage made with the team's macros, and the tooling tables left out. */
    private static function compose(Options $options): Pipeline
    {
        return LaravelSchema::defaults($options)
            ->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage(self::macros()))
            ->after(LaravelSchema::STAGE_APPLY, self::withoutTooling());
    }

    /** The extraction `compose` makes of an application whose second migration is `invoices`. */
    private static function extraction(callable $compose, string $invoices): \stdClass
    {
        $root = Requests::repository([
            'composer.json' => self::LARAVEL,
            'database/migrations/2024_01_01_000000_create_users_table.php' => self::USERS,
            'database/migrations/2024_01_02_000000_create_invoices_table.php' => $invoices,
        ]);

        return Requests::extract($root, [], $compose);
    }

    public function testATeamsSchemaConventionsComposeOnTheDefault(): void
    {
        $builtIn = self::extraction(LaravelSchema::defaults(...), self::INVOICES);
        $extended = self::extraction(self::compose(...), self::INVOICES);

        // The built-in can't know the macros: both calls are unresolved, and the tooling table is listed.
        Assert::same(2, count(Requests::unresolved($builtIn)));
        Assert::same(true, isset(Requests::entities($builtIn)['table:telescope_entries']));
        Assert::same([], Requests::unresolved($extended));
        $tables = Requests::entities($extended);
        Assert::same(false, isset($tables['table:telescope_entries']));

        $total = $tables['column:invoices/total'];
        Assert::same('decimal(12, 2)', $total->data->type);
        Assert::same(true, $total->data->unsigned);
        Assert::same(12, $total->evidence[0]->location->line);
        $createdBy = $tables['column:invoices/created_by'];
        Assert::same(true, $createdBy->data->nullable);
        Assert::same(13, $createdBy->evidence[0]->location->line);
        Assert::same(true, isset($tables['column:invoices/updated_by']));
        $references = array_filter($extended->relationships, static fn (object $relationship): bool => $relationship->kind === 'references' && $relationship->to === 'table:users');
        Assert::same(2, count($references));

        // Everything else the built-in draws is there, as the built-in draws it.
        foreach (Requests::entities($builtIn) as $id => $entity) {
            if (!str_contains($id, 'telescope_')) {
                Assert::same(json_encode($entity), json_encode($tables[$id] ?? null), $id);
            }
        }
    }

    public function testAMacroThatCantApplyIsListedAtItsCall(): void
    {
        $invoices = str_replace(
            ["\$table->money('total');", '$table->auditColumns();'],
            ['$table->money($name);', "\$table->auditColumns()->comment('who');"],
            self::INVOICES,
        );
        $reasons = Requests::unresolved(self::extraction(self::compose(...), $invoices));
        Assert::same(true, in_array([12, "money takes the column's name"], $reasons, true), json_encode($reasons));
        Assert::same(true, in_array([13, 'calls a method on what a macro adds'], $reasons, true), json_encode($reasons));
    }

    /** A macro whose PHP ends before a control structure's body is listed at its call, as one the reader can't read. */
    public function testAMacroWhosePhpEndsBeforeABodyIsListedAtItsCall(): void
    {
        $invoices = str_replace('$table->auditColumns();', '$table->guarded();', self::INVOICES);
        $macros = self::macros()->define('guarded', new Macro(static fn (): string => 'if (true)'));
        $compose = static fn (Options $options): Pipeline => LaravelSchema::defaults($options)
            ->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage($macros));
        $extraction = self::extraction($compose, $invoices);
        $source = 'database/migrations/2024_01_02_000000_create_invoices_table.php';
        Assert::same(
            [[13, "its macro's PHP Projections can't read: {$source} ends before the body of the `if` on line 2"]],
            Requests::unresolved($extraction),
        );
        Assert::same(true, isset(Requests::entities($extraction)['column:invoices/total']));
    }

    public function testEachStateKeepsItsApplicationWhenAStageReordersThem(): void
    {
        $root = Requests::repository([
            'admin/composer.json' => self::LARAVEL,
            'admin/database/migrations/2024_01_01_000000_create_tables.php' => self::INVOICES,
            'api/composer.json' => self::LARAVEL,
            'api/database/migrations/2024_01_01_000000_create_tables.php' => self::USERS,
        ]);
        $reversed = new Stage('reversed', static function (Schema $schema): void {
            $schema->states = array_reverse($schema->states);
        });
        $extraction = Requests::extract($root, [], static fn (Options $options): Pipeline => LaravelSchema::defaults($options)->after(LaravelSchema::STAGE_APPLY, $reversed));
        $tables = Requests::entities($extraction);
        Assert::same(true, isset($tables['table:api/users']));
        Assert::same(true, isset($tables['table:admin/invoices']));
        $applications = $extraction->metadata->applications;
        Assert::same('api', $applications[0]->path);
        Assert::same('api/database/migrations/2024_01_01_000000_create_tables.php', $applications[0]->migrations[0]->source);
    }

    /** A stage's columns, in the order the migrations give them, as `after()` and `first()` place them. */
    public function testAStageSeesTheColumnsInTheOrderTheMigrationsGiveThem(): void
    {
        $order = [];
        $seen = new Stage('seen', static function (Schema $schema) use (&$order): void {
            $tickets = array_values(array_filter($schema->states[0]->state->tables, static fn (Table $table): bool => $table->name === 'tickets'))[0];
            $order = array_map(static fn ($column): string => $column->name, $tickets->columns);
        });
        Requests::extract(Requests::fixtures('helpdesk/v2'), [], static fn (Options $options): Pipeline => LaravelSchema::defaults($options)->after(LaravelSchema::STAGE_APPLY, $seen));
        Assert::same(
            ['id', 'team_id', 'category_id', 'assignee_id', 'title', 'body', 'status', 'priority', 'first_response_at', 'created_at', 'updated_at', 'deleted_at'],
            $order,
        );
    }

    public function testACompositionNamingAStageItLacksFailsNamingItsStages(): void
    {
        $error = Assert::throws(\InvalidArgumentException::class, '…', static fn () => LaravelSchema::defaults(new Options())->after('migrations', new Stage('mine', static fn () => null)));
        $stages = 'laravel-schema/files, laravel-schema/apply, laravel-schema/tables';
        Assert::same(true, str_contains($error->getMessage(), 'a stage after `migrations`') && str_contains($error->getMessage(), $stages), $error->getMessage());
        $error = Assert::throws(\InvalidArgumentException::class, '…', static fn () => LaravelSchema::defaults(new Options())->replace('nope', new Stage('mine', static fn () => null)));
        Assert::same(true, str_contains($error->getMessage(), "a stage in place of `nope`, which it doesn't have"), $error->getMessage());
    }

    /** What the apply stage makes of an application is its own: an `Applied` with its root, dump and migrations read. */
    public function testTheApplyStageKeepsEachApplicationsRootAndMigrations(): void
    {
        $states = [];
        $seen = new Stage('seen', static function (Schema $schema) use (&$states): void {
            $states = $schema->states;
        });
        Requests::extract(Requests::fixtures('squashed'), [], static fn (Options $options): Pipeline => LaravelSchema::defaults($options)->after(LaravelSchema::STAGE_APPLY, $seen));
        Assert::same(1, count($states));
        Assert::same(true, $states[0] instanceof Applied);
        Assert::same(['', 'database/schema/mysql-schema.sql'], [$states[0]->root, $states[0]->dump]);
        Assert::same([false, true], array_map(static fn (array $migration): bool => $migration['applied'], $states[0]->migrations));
    }
}
