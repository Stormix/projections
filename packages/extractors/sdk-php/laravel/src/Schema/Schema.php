<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Laravel\Applications;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Schema\Dump\Dump;
use GitHubNext\Projections\Laravel\Schema\Migration\Reader;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * What stages share: the revision they read, the applications read, the state each one's dump and migrations build,
 * and the entities, relationships and metadata they draw.
 */
final class Schema
{
    /** What the extraction says it doesn't show, in its metadata (with a count of the statements not applied). */
    public const array LIMITATIONS = [
        "The schema a new database has after the migrations in database/migrations (and inputs.paths), applied in file-name order without PHP or a database; migrations a package or a service provider's loadMigrationsFrom adds are read only when inputs.paths names their directory.",
        "Types are Laravel's Blueprint types with the arguments Laravel gives them (string(255), decimal(8, 2)), not a database's SQL types; Schema::defaultStringLength set in a service provider isn't read, and a schema dump's SQL types are mapped back to Blueprint types.",
        'Conditions on what the schema has (Schema::hasTable, hasColumn, hasColumns, hasIndex) are evaluated; any other condition, a loop, raw SQL (DB::statement), a computed name and a method Projections doesn\'t know are listed in metadata.unresolved, and statements that change rows rather than the schema in metadata.skipped.',
        "foreignId()->constrained() references the table its column names, pluralized with English rules; foreignIdFor() a model's default table and key, not a \$table or \$primaryKey the model overrides.",
        "A table no migration read creates (a package's) is shown with only the changes the migrations read make to it, marked external.",
        "Migrations run against another connection (Schema::connection, \$connection) are shown with that connection in their tables' IDs.",
    ];

    /** @var list<Application> Each application's schema dump and migrations, by the files stage. */
    public array $applications = [];

    /**
     * @var list<Applied> Each application's state and the migrations it read, by the apply stage: what the tables stage
     *     draws and the metadata describes, each under its own application.
     */
    public array $states = [];

    /** @var list<array<string, mixed>> The extraction's entities, by the tables stage. */
    public array $entities = [];

    /** @var list<array<string, mixed>> The extraction's relationships, by the tables stage. */
    public array $relationships = [];

    /**
     * @var array<string, mixed> More metadata of the extraction, beside its framework, applications, unresolved and
     *     skipped statements and limitations.
     */
    public array $metadata = [];

    /** Whether the files stage checked the subject's anchors, any of which exists (`$found`). */
    private bool $checked = false;

    private bool $found = false;

    /** @var array<string, true> The subject's anchors checked that don't exist. */
    private array $lacking = [];

    /** @var array<string, true> The declared inputs the revision lacks: a dump `inputs.dump` names. */
    private array $missing = [];

    /** What stages start from for the revision `request` examines. */
    public function __construct(public readonly Request $request) {}

    /**
     * The files stage: the `application` directory, or each application whose composer.json requires
     * laravel/framework, with its schema dump (`dump`, or the one in `database/schema`) and migrations (and those in
     * the directories `paths`), each checked as its input is (`Options`) before anything is read.
     *
     * @param list<string> $paths
     *
     * @throws ExtractorFailedException an input is invalid, or a file can't be read
     */
    public function readFiles(?string $application, array $paths, ?string $dump): void
    {
        Options::check($application, $paths, $dump);
        $files = $this->request->files();
        $roots = Files::roots($this->request, $files, $application);
        $extra = array_map(static fn (string $path): string => Files::directory($path) . '/', $paths);
        if (count($roots) > 1 && ($extra !== [] || $dump !== null)) {
            $summary = $extra !== []
                ? "inputs.paths names one application's migrations, but the repository has several: select it with inputs.application"
                : "inputs.dump names one application's schema dump, but the repository has several: select it with inputs.application";
            throw Extractor::fail($summary, "The repository's Laravel applications are " . implode(', ', array_map(static fn (string $root): string => $root === '' ? '.' : rtrim($root, '/'), $roots)));
        }
        $applications = [];
        $listed = [];
        foreach ($roots as $root) {
            $directories = ["{$root}database/migrations/", ...$extra];
            $migrations = array_values(array_filter($files, static function (string $file) use ($directories, $root): bool {
                $within = array_filter($directories, static fn (string $directory): bool => Files::inDirectory($file, $directory)) !== [];

                return $within && !Applications::ignored(str_starts_with($file, $root) ? substr($file, strlen($root)) : $file);
            }));
            $dumped = $dump === null ? Files::dump($this->request, $files, $root) : $this->declaredDump($dump);
            array_push($listed, ...$migrations);
            if ($dumped !== null) {
                $listed[] = $dumped;
            }
            $read = array_map(fn (string $path): array => [$path, Files::read($this->request, $path, "A migration can't be read: save it as UTF-8, at most 32 MiB")], $migrations);
            $dumpRead = $dumped === null ? null : [$dumped, Files::read($this->request, $dumped, "A schema dump can't be read: save it as UTF-8, at most 32 MiB, or dump it again with php artisan schema:dump")];
            if ($dumpRead !== null || $read !== []) {
                $applications[] = new Application($root, $dumpRead, $read);
            }
        }
        // A revision before the application had migrations has no tables.
        $anchors = ['**/database/migrations/*.php', '**/database/schema/*-schema.sql'];
        if ($application !== null) {
            $root = $roots[0] ?? '';
            $anchors = ["{$root}database/migrations/*.php", "{$root}database/schema/*-schema.sql"];
        }
        foreach ($extra as $directory) {
            $anchors[] = "{$directory}*.php";
        }
        $this->anchors($anchors, $listed);
        $this->applications = $applications;
    }

    /**
     * The dump `inputs.dump` names, when the revision has it; one it lacks is a missing input.
     *
     * @throws ExtractorFailedException it names no file in the project
     */
    private function declaredDump(string $dump): ?string
    {
        try {
            $exists = $this->request->subjectExists($dump);
        } catch (\InvalidArgumentException $error) {
            // What the subject's anchor is said to be, as the failure's own words.
            throw Extractor::fail($error->getMessage());
        }
        $this->checked = true;
        $this->found = $this->found || $exists;
        if (!$exists) {
            $name = $dump;
            while (str_starts_with($name, './')) {
                $name = substr($name, 2);
            }
            $name = rtrim($name, '/');
            $this->lacking[$name] = true;
            // A declared dump the revision lacks is a missing input even when migrations are there.
            $this->missing[$name] = true;
        }

        return $exists ? $dump : null;
    }

    /**
     * The subject's anchors: the alternative globs `anchors`, matched against the files read, `listed`. Those that
     * match are its anchors; when none does, every one is missing, and the subject is absent unless the dump named
     * exists.
     *
     * @param list<string> $anchors
     * @param list<string> $listed
     */
    private function anchors(array $anchors, array $listed): void
    {
        $matching = [];
        foreach ($anchors as $anchor) {
            $expression = self::glob($anchor);
            foreach ($listed as $file) {
                if (preg_match($expression, $file) === 1) {
                    $matching[] = $anchor;
                    break;
                }
            }
        }
        $this->checked = true;
        foreach ($matching as $anchor) {
            $this->request->subjectMatches($anchor);
            $this->found = true;
        }
        if ($matching === []) {
            foreach ($anchors as $anchor) {
                $this->lacking[$anchor] = true;
            }
        }
    }

    /** A glob anchor as the Rust SDK matches one: `*` within a folder, `**` across folders, `?` one character. */
    private static function glob(string $pattern): string
    {
        $expression = '';
        $length = strlen($pattern);
        for ($at = 0; $at < $length; $at++) {
            $c = $pattern[$at];
            if ($c === '*' && ($pattern[$at + 1] ?? '') === '*') {
                $at++;
                if (($pattern[$at + 1] ?? '') === '/') {
                    $at++;
                    $expression .= '(?:.*/)?';
                } else {
                    $expression .= '.*';
                }
            } elseif ($c === '*') {
                $expression .= '[^/]*';
            } elseif ($c === '?') {
                $expression .= '[^/]';
            } else {
                $expression .= preg_quote($c, '~');
            }
        }

        return "~^{$expression}$~Du";
    }

    /** The apply stage: each application's dump and migrations applied, with the team's `macros`. */
    public function apply(Macros $macros): void
    {
        foreach ($this->applications as $application) {
            $this->states[] = self::applied($application, $macros);
        }
    }

    /** The application's state after its dump and migrations, with the team's Blueprint `macros`, and the migrations it read. */
    public static function applied(Application $application, Macros $macros): Applied
    {
        $state = new State();
        $included = [];
        if ($application->dump !== null) {
            [$state, $included] = Dump::read($application->dump[1], $application->dump[0]);
        }
        $migrations = $application->migrations;
        usort($migrations, static fn (array $a, array $b): int => strcmp(Files::migrationName($a[0]), Files::migrationName($b[0])) ?: strcmp($a[0], $b[0]));
        $read = [];
        foreach ($migrations as [$path, $source]) {
            $name = Files::migrationName($path);
            $applied = !isset($included[$name]);
            if ($applied) {
                try {
                    Reader::apply($state, $path, $source, $macros);
                } catch (SyntaxException $error) {
                    $state->unresolved[] = new Unresolved($name, "PHP Projections can't read: {$error->getMessage()}", new Origin($path, 1));
                }
            }
            $read[] = ['migration' => $name, 'source' => $path, 'applied' => $applied];
        }

        return new Applied($application->root, $application->dump[0] ?? null, $state, $read);
    }

    /** The tables stage: each application's tables, columns, indexes and foreign keys as entities and relationships. */
    public function draw(): void
    {
        [$entities, $relationships] = Builder::extraction(array_map(static fn (Applied $applied): array => [$applied->root, $applied->state], $this->states));
        array_push($this->entities, ...$entities);
        array_push($this->relationships, ...$relationships);
    }

    /**
     * The extraction: the entities and relationships, and metadata naming the framework, each application with its
     * dump and migrations, the statements not applied or skipped and the limitations, with a line in the run's log for
     * each statement not applied and each note reading them gave.
     *
     * @return array<string, mixed>
     */
    public function extraction(): array
    {
        [$unresolved, $skipped, $diagnostics] = [[], [], []];
        foreach ($this->states as $applied) {
            foreach ($applied->state->unresolved as $item) {
                $diagnostics[] = "{$item->origin->source}:{$item->origin->line}: not applied ({$item->reason}): {$item->text}";
            }
            array_push($diagnostics, ...$applied->state->notes);
            array_push($unresolved, ...array_map(self::listed(...), $applied->state->unresolved));
            array_push($skipped, ...array_map(self::listed(...), $applied->state->skipped));
        }
        foreach ($diagnostics as $line) {
            // A line of its own, ending where it does: one ending in a newline gets no second one.
            if ($line !== '') {
                Extractor::log(str_ends_with($line, "\n") ? substr($line, 0, -1) : $line);
            }
        }
        $limitations = self::LIMITATIONS;
        if ($unresolved !== []) {
            $count = count($unresolved);
            $limitations[] = $count === 1 ? '1 statement was not applied; metadata.unresolved lists each.' : "{$count} statements were not applied; metadata.unresolved lists each.";
        }
        $dumped = array_filter($this->states, static fn (Applied $applied): bool => $applied->dump !== null) !== [];
        $metadata = $this->metadata;
        $metadata['framework'] = 'laravel';
        $metadata['authority'] = $dumped ? 'Laravel schema dump and migrations, applied by Projections' : 'Laravel migrations, applied by Projections';
        $metadata['applications'] = array_map(static fn (Applied $applied): array => [
            'path' => rtrim($applied->root, '/'),
            'dump' => $applied->dump,
            'migrations' => array_map(static fn (array $migration): object => (object) $migration, $applied->migrations),
        ], $this->states);
        $metadata['unresolved'] = $unresolved;
        $metadata['skipped'] = $skipped;
        $metadata['limitations'] = $limitations;
        $this->checkColumns();

        return [
            'protocolVersion' => 0,
            'schema' => 'database/v0',
            'entities' => $this->entities,
            'relationships' => $this->relationships,
            'metadata' => (object) $metadata,
            ...$this->subject(),
        ];
    }

    /**
     * What the extraction says of its subject, beside what the request records of the anchors it checked: the declared
     * inputs the revision lacks, and the anchors it lacks with the subject absent when no anchor exists.
     *
     * @return array<string, mixed>
     */
    private function subject(): array
    {
        $missing = $this->missing;
        if ($this->checked && !$this->found) {
            $missing += $this->lacking;
        }
        $subject = [];
        if ($missing !== []) {
            $names = array_map('strval', array_keys($missing));
            sort($names, SORT_STRING);
            $subject['missingInputs'] = $names;
        }
        if ($this->checked && !$this->found) {
            $subject['presence'] = 'absent';
        }

        return $subject;
    }

    /**
     * That each column has its type, as `database/v0` requires, checked in the order the columns were drawn.
     *
     * @throws ExtractorFailedException one has none
     */
    private function checkColumns(): void
    {
        foreach ($this->entities as $entity) {
            $entity = (array) $entity;
            if (($entity['kind'] ?? null) !== 'column') {
                continue;
            }
            $type = ((array) ($entity['data'] ?? []))['type'] ?? null;
            $label = 'Database column ' . json_encode($entity['id'] ?? null, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS) . ' data.type';
            if (!is_string($type)) {
                throw Extractor::fail("{$label} must be a nonempty string");
            } elseif (Unicode::trim($type) === '' || str_contains($type, "\0")) {
                throw Extractor::fail("{$label} must be a nonempty string without NULs");
            }
        }
    }

    /** @return array{source: string, line: int, text: string, reason: string} */
    private static function listed(Unresolved $item): array
    {
        return ['source' => $item->origin->source, 'line' => $item->origin->line, 'text' => $item->text, 'reason' => $item->reason];
    }
}
