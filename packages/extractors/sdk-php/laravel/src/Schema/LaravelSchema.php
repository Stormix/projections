<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Laravel\Macros;

/**
 * The core of the `laravel-schema` built-in, public so a team composes its own schema conventions on top of it rather
 * than fork it: the tables a Laravel application's migrations build, as `database/v0`, read statically, without
 * running the application, Composer or a database.
 *
 * Each file in `database/migrations` is a class whose `up()` calls the schema builder: `Schema::create` and
 * `Schema::table` with a Blueprint callback that adds columns (`$table->string('email')->unique()`), indexes and
 * foreign keys, and `Schema::drop`, `dropIfExists` and `rename`. Laravel runs them in file-name order; Projections
 * applies them in that order to the tables a new database would have. When the application has squashed its
 * migrations with `php artisan schema:dump`, the dump is the starting point and only the migrations it doesn't list are
 * applied, as `php artisan migrate` does. A statement it can't follow statically is listed as unresolved, never
 * guessed.
 *
 * The built-in is `defaults`, a composition of named stages over a `Schema`, each made by its factory from the
 * definition's inputs, read once into `Options`: `files` (`STAGE_FILES`) reads each application's schema dump and
 * migrations, `applyStage` (`STAGE_APPLY`) applies them with the team's `Macros` and `tables` (`STAGE_TABLES`) draws
 * the tables. A team's `Blueprint::macro`s are macros of its own (`Macros::define`), each the PHP a call to it stands
 * for with the Blueprint as `$table`, given to the apply stage it makes in place of the built-in's; a stage after it can
 * change the tables applied. `run` runs a composition as an extractor process, and `extract` is the same as a function
 * of the request.
 */
final class LaravelSchema
{
    /** The built-in's extractor ID. */
    public const string EXTRACTOR = 'laravel-schema';

    /** Reads each application's schema dump and migrations (`files`, `Schema::$applications`). */
    public const string STAGE_FILES = 'laravel-schema/files';

    /** Applies each application's dump and migrations with the team's macros (`applyStage`). */
    public const string STAGE_APPLY = 'laravel-schema/apply';

    /** Draws each application's tables, columns, indexes and foreign keys as entities and relationships (`tables`). */
    public const string STAGE_TABLES = 'laravel-schema/tables';

    private function __construct() {}

    /**
     * The files stage (`STAGE_FILES`): the `application` directory, or each Laravel application found, with its schema
     * dump (`dump`, or the one in `database/schema`) and migrations (and those in the directories `paths`)
     * (`Options::$application`, `Options::$paths`, `Options::$dump`, checked as their inputs are).
     *
     * @param list<string> $paths
     *
     * @return Stage<Schema>
     */
    public static function files(?string $application, array $paths, ?string $dump): Stage
    {
        return new Stage(self::STAGE_FILES, static fn (Schema $schema) => $schema->readFiles($application, $paths, $dump));
    }

    /**
     * The apply stage (`STAGE_APPLY`): each application's dump and migrations applied, with the team's `macros` (none
     * in the built-in).
     *
     * @return Stage<Schema>
     */
    public static function applyStage(Macros $macros): Stage
    {
        return new Stage(self::STAGE_APPLY, static fn (Schema $schema) => $schema->apply($macros));
    }

    /**
     * The tables stage (`STAGE_TABLES`): each application's tables, columns, indexes and foreign keys as entities and
     * relationships.
     *
     * @return Stage<Schema>
     */
    public static function tables(): Stage
    {
        return new Stage(self::STAGE_TABLES, static fn (Schema $schema) => $schema->draw());
    }

    /**
     * The `laravel-schema` built-in: its stages, in order, the files stage given `options`.
     *
     * @return Pipeline<Schema>
     */
    public static function defaults(Options $options): Pipeline
    {
        return new Pipeline(self::files($options->application, $options->paths, $options->dump), self::applyStage(new Macros()), self::tables());
    }

    /**
     * The extraction `compose(options)` makes of the revision `request` examines, the definition's inputs read into
     * `Options` first: the built-in's, for `defaults`. A stage's own failure is the extraction's, in its words.
     *
     * @param callable(Options): Pipeline<Schema> $compose
     *
     * @return array<string, mixed>
     */
    public static function extract(Request $request, callable $compose): array
    {
        $pipeline = $compose(Options::read($request->definition()));
        $schema = new Schema($request);
        $pipeline->run($schema);

        return $schema->extraction();
    }

    /**
     * Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction where the
     * runner asked for it (`Extractor::run`). The built-in is `LaravelSchema::run(LaravelSchema::defaults(...))`.
     *
     * @param callable(Options): Pipeline<Schema> $compose
     */
    public static function run(callable $compose): never
    {
        Extractor::run(static fn (Request $request): array => self::extract($request, $compose));
    }
}
