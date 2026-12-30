<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Laravel\Applications;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * What stages share: the revision they read, the applications found and read, and the entities and metadata they
 * draw.
 */
final class Routing
{
    /** Route files, under an application's directory. */
    private const string ROUTE_FILES = 'routes/*.php';

    /** The files that register an application's routes (Laravel 11's and an older application's), under its directory. */
    private const array REGISTRATIONS = ['bootstrap/app.php', 'app/Providers/RouteServiceProvider.php'];

    /** The most a route file read may hold, as a Rust built-in read it. */
    private const int MAX_BYTES = 32 * 1024 * 1024;

    /** @var list<string> Each application's directory (`''` or ending in `/`) with route files, by the applications stage. */
    public array $roots = [];

    /** @var list<Application> Each application's routes, middleware and unresolved declarations, by the read stage. */
    public array $applications = [];

    /** @var list<array<string, mixed>> The extraction's entities, by the entities stage. */
    public array $entities = [];

    /** @var array<string, mixed> More metadata of the extraction, beside its framework, applications, unresolved count and limitations. */
    public array $metadata = [];

    /** Whether the applications stage found none of the subject's anchors among the files it reads, `lacking`. */
    private bool $absent = false;

    /** @var list<string> The subject's anchors, when it is absent. */
    private array $lacking = [];

    /** @param Request $request the revision the stages read: its files and the definition's inputs */
    public function __construct(public readonly Request $request) {}

    /**
     * A repository-relative file's contents, or null when the revision doesn't list it or it can't be read as UTF-8.
     *
     * @param array<string, true> $listed
     */
    private function source(array $listed, string $path): ?string
    {
        if (!isset($listed[$path])) {
            return null;
        }
        try {
            $bytes = $this->request->readBytes($path, self::MAX_BYTES);
        } catch (\Throwable) {
            return null;
        }

        return Unicode::utf8Error($bytes) === null ? $bytes : null;
    }

    /** @return \Closure(string): ?string */
    private function reader(): \Closure
    {
        $listed = array_fill_keys($this->request->files(), true);

        return fn (string $path): ?string => $this->source($listed, $path);
    }

    /**
     * The applications stage: the one `application` names (`Options::$application`, read as `inputs.application` is),
     * or each application whose composer.json requires laravel/framework, that has route files or a registration of
     * them.
     */
    public function findApplications(?string $application): void
    {
        $named = $application === null ? null : Options::root($application);
        $files = $this->request->files();
        $roots = $named === null ? Applications::find($files, $this->reader()) : [$named];
        // The route files, and the files that register them, which may load routes from anywhere.
        $subjects = [self::ROUTE_FILES, ...self::REGISTRATIONS];
        $anchors = array_map(static fn (string $file): string => $named === null ? "**/{$file}" : "{$named}{$file}", $subjects);
        $roots = array_values(array_filter($roots, static fn (string $root): bool => self::hasRoutes($files, $root)));
        $listed = array_values(array_filter($files, static function (string $file) use ($roots): bool {
            foreach ($roots as $root) {
                if (str_starts_with($file, $root)) {
                    $rest = substr($file, strlen($root));
                    if (str_starts_with($rest, 'routes/') || in_array($rest, self::REGISTRATIONS, true)) {
                        return true;
                    }
                }
            }

            return false;
        }));
        // A revision before the application had routes has none.
        $this->anchors($named, $anchors, $listed);
        $this->roots = $roots;
    }

    /**
     * Whether an application has routes to read: route files, or a registration that may load them from elsewhere
     * (`withRouting(using: ...)`, a provider's `loadRoutesFrom`).
     *
     * @param list<string> $files
     */
    private static function hasRoutes(array $files, string $root): bool
    {
        foreach ($files as $file) {
            if (!str_starts_with($file, $root)) {
                continue;
            }
            $rest = substr($file, strlen($root));
            if (in_array($rest, self::REGISTRATIONS, true)) {
                return true;
            } elseif (str_starts_with($rest, 'routes/')) {
                $name = substr($rest, strlen('routes/'));
                if (!str_contains($name, '/') && str_ends_with($name, '.php')) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * The subject's anchors: the alternative globs `anchors`, matched against the files read, `listed`. Those that match
     * are its anchors; when none does, every one is missing, and the subject is absent. `named` is the application
     * `inputs.application` names, if any: its anchors match no file of the revision outside `listed`, so the request
     * checks them, leaving out one outside the declared scope; any other's are globs no scope leaves out.
     *
     * @param list<string> $anchors
     * @param list<string> $listed
     */
    private function anchors(?string $named, array $anchors, array $listed): void
    {
        $matching = array_values(array_filter($anchors, static function (string $anchor) use ($listed): bool {
            $expression = self::glob($anchor);
            foreach ($listed as $file) {
                if (preg_match($expression, $file) === 1) {
                    return true;
                }
            }

            return false;
        }));
        if ($matching !== []) {
            foreach ($matching as $anchor) {
                $this->request->subjectMatches($anchor);
            }
        } elseif ($named !== null && strpbrk($named, '*?') === false) {
            $this->request->subjectMatchesAny($anchors);
        } else {
            $this->absent = true;
            $this->lacking = $anchors;
        }
    }

    /** A glob anchor as the SDKs match one: `*` within a folder, `**` across folders, `?` one character. */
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

    /** The read stage: each application's routes, middleware and unresolved declarations, with the team's `macros`. */
    public function read(Macros $macros): void
    {
        $files = $this->request->files();
        $read = $this->reader();
        foreach ($this->roots as $root) {
            $this->applications[] = LaravelRoutes::readApplication($root, $files, $read, $macros);
        }
    }

    /** The entities stage: each application's routes, middleware and unresolved declarations as entities. */
    public function draw(): void
    {
        foreach ($this->applications as $application) {
            array_push($this->entities, ...Entities::of(rtrim($application->root, '/'), $application->routes, $application->middleware, $application->unresolved));
        }
    }

    /**
     * The extraction: the entities, and metadata naming the framework, each application and the route files it read,
     * how many declarations weren't expanded and the limitations, with a line in the run's log for each route file the
     * registration doesn't reach and one when any declaration wasn't expanded.
     *
     * @return array<string, mixed>
     */
    public function extraction(): array
    {
        $unresolved = 0;
        foreach ($this->applications as $application) {
            $unresolved += count($application->unresolved);
            foreach ($application->files as [$file, $registered]) {
                if (!$registered) {
                    Extractor::log("{$file} isn't registered by {$application->registration}; its routes are read without a group's middleware or prefix");
                }
            }
        }
        if ($unresolved > 0) {
            Extractor::log("{$unresolved} routing declarations weren't expanded; they are listed as unresolved entities");
        }
        $metadata = $this->metadata;
        $metadata['framework'] = 'laravel';
        $metadata['authority'] = 'Laravel route files, evaluated statically by Projections';
        $metadata['applications'] = array_map(static fn (Application $application): array => [
            'path' => rtrim($application->root, '/'),
            'registration' => $application->registration,
            'files' => array_map(static fn (array $file): array => ['file' => $file[0], 'registered' => $file[1]], $application->files),
        ], $this->applications);
        $metadata['unresolved'] = $unresolved;
        $metadata['limitations'] = LaravelRoutes::LIMITATIONS;
        $extraction = [
            'protocolVersion' => 0,
            'schema' => 'api/v0',
            'entities' => $this->entities,
            'relationships' => [],
            'metadata' => (object) $metadata,
        ];
        if ($this->absent) {
            $lacking = $this->lacking;
            sort($lacking, SORT_STRING);
            $extraction['missingInputs'] = $lacking;
            $extraction['presence'] = 'absent';
        }

        return $extraction;
    }
}
