<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\Stage;

/**
 * The core of the `php-public-api` built-in, public so a team composes its own conventions on top of it rather than
 * fork it: a Composer package's public API, read statically, without running PHP's code or the repository's.
 *
 * The built-in is `defaults`, a composition of named stages over an `Api`, each made by its factory: `manifest`
 * (`STAGE_MANIFEST`) reads `composer.json` in `Options::$root` and the sources it autoloads, `parse` (`STAGE_PARSE`)
 * reads each source's declarations, and `declarations` (`STAGE_DECLARATIONS`) writes the public ones in
 * `Options::$namespaces`. A team's conventions are stages of its own between them. `run` runs a composition as an
 * extractor process, and `extract` is the same as a function of the request.
 */
final class PublicApi
{
    /** The built-in's name. */
    public const string EXTRACTOR = 'php-public-api';

    /** Reads `composer.json` in `Options::$root` and the sources it autoloads. */
    public const string STAGE_MANIFEST = 'php-public-api/manifest';

    /** Reads each source's declarations. */
    public const string STAGE_PARSE = 'php-public-api/parse';

    /** Writes the public declarations. */
    public const string STAGE_DECLARATIONS = 'php-public-api/declarations';

    private function __construct() {}

    /**
     * The manifest stage (`STAGE_MANIFEST`): `composer.json` in `root` (`Options::$root`) and the sources it autoloads.
     *
     * @return Stage<Api>
     */
    public static function manifest(string $root): Stage
    {
        return new Stage(self::STAGE_MANIFEST, static fn (Api $api) => $api->readManifest($root));
    }

    /**
     * The parse stage (`STAGE_PARSE`): each source's declarations.
     *
     * @return Stage<Api>
     */
    public static function parse(): Stage
    {
        return new Stage(self::STAGE_PARSE, static fn (Api $api) => $api->parse());
    }

    /**
     * The declarations stage (`STAGE_DECLARATIONS`): the public declarations in `namespaces` (`Options::$namespaces`;
     * none for every namespace), as `api/v0`.
     *
     * @param list<string> $namespaces
     *
     * @return Stage<Api>
     */
    public static function declarations(array $namespaces): Stage
    {
        return new Stage(self::STAGE_DECLARATIONS, static fn (Api $api) => $api->declare($namespaces));
    }

    /**
     * The `php-public-api` built-in: its stages, in order, each given its part of `options`.
     *
     * @return Pipeline<Api>
     */
    public static function defaults(Options $options): Pipeline
    {
        return new Pipeline(self::manifest($options->root), self::parse(), self::declarations($options->namespaces));
    }

    /**
     * The extraction `compose(options)` builds from the revision `request` examines, the definition's inputs read into
     * `Options` first. A stage's own failure is the extraction's, in its words.
     *
     * @param callable(Options): Pipeline<Api> $compose
     *
     * @return array<string, mixed>
     */
    public static function extract(Request $request, callable $compose): array
    {
        $pipeline = $compose(Options::read($request->definition()));
        $api = new Api($request);
        $pipeline->run($api);

        return $api->extraction();
    }

    /**
     * Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction where the
     * runner asked for it (`Extractor::run`). The built-in is `PublicApi::run(PublicApi::defaults(...))`.
     *
     * @param callable(Options): Pipeline<Api> $compose
     */
    public static function run(callable $compose): never
    {
        Extractor::run(static fn (Request $request): array => self::extract($request, $compose));
    }
}
