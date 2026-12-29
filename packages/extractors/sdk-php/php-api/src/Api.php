<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

use GitHubNext\Projections\Extractor\Diagnostic;
use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\PhpApi\Emit\Builder;
use GitHubNext\Projections\PhpApi\Parse\Lexer;
use GitHubNext\Projections\PhpApi\Parse\ParseException;
use GitHubNext\Projections\PhpApi\Parse\Parser;

/**
 * What the stages read and build: the package's manifest and sources, their declarations, then the API. A team's stage
 * between them reads and changes it: a declaration's doc comment tags and attributes are in its `Declared`, and
 * `retain` leaves out the ones a team's markers say aren't API.
 */
final class Api
{
    /** The ecosystem the extraction declares, which selects compatibility rules. */
    public const string ECOSYSTEM = 'php';

    /** The extraction schema. */
    public const string SCHEMA = 'api/v0';

    /** The largest PHP source read, in bytes; a larger one is left out, listed as unresolved. */
    public const int MAX_SOURCE_BYTES = 32 * 1024 * 1024;

    /** What the extraction's metadata says it read and how. */
    public const string ANALYSIS = 'PHP source read statically, never run: the files composer.json autoloads, their public declarations and the protected members of classes that can be extended, leaving out @internal ones';

    /** The package's directory, relative to the repository (`Options::$root`), by the manifest stage; empty for its root. */
    public string $root = '';

    /** Whether the revision lacks `composer.json` (before the package was added): later stages do nothing, and the extraction is absent. */
    public bool $absent = false;

    /** The parsed `composer.json`, by the manifest stage. */
    public \stdClass $manifest;

    /** @var list<string> The PHP files the package autoloads, in path order, by the manifest stage. */
    public array $sources = [];

    /** @var list<Parsed> Each readable source's declarations, by the parse stage. */
    public array $parsed = [];

    /** @var list<array{source: string, line: ?int, reason: string}> The sources that can't be read, by the parse stage. */
    public array $unresolved = [];

    /** @var list<array<string, mixed>> The public declarations, by the declarations stage. */
    public array $entities = [];

    /** @var list<array<string, mixed>> The `contains` relationships between them, by the declarations stage. */
    public array $relationships = [];

    /** @var array<string, mixed> The extraction's metadata, by the declarations stage. */
    public array $metadata = [];

    /** Nothing read yet, for `request`, the revision's files and the definition's inputs. */
    public function __construct(public readonly Request $request)
    {
        $this->manifest = new \stdClass();
    }

    /**
     * The manifest stage: reads `composer.json` in `root` (`Options::$root`), normalized as `inputs.root` is, and the
     * sources its `autoload` names. A manifest without an `autoload` fails: there is no API to read.
     *
     * @throws ExtractorFailedException the root is invalid, or the manifest can't be read, isn't an object or autoloads nothing
     */
    public function readManifest(string $root): void
    {
        $this->root = Options::packageRoot($root);
        $path = Composer::join($this->root, Composer::COMPOSER_JSON);
        // The manifest is the subject: a revision without it (before the package was added) has no API.
        if (!$this->request->subjectExists($path)) {
            $this->absent = true;
            return;
        }
        try {
            $text = $this->request->readBytes($path, self::MAX_SOURCE_BYTES);
            if (preg_match('//u', $text) !== 1) {
                throw new \RuntimeException("Cannot read UTF-8 extractor input {$path}");
            }
        } catch (\Throwable $error) {
            throw Extractor::fail('The package\'s manifest can\'t be read: save it as UTF-8, at most 32 MiB', new Diagnostic($error->getMessage(), $path));
        }
        try {
            $this->manifest = Composer::manifest($text);
        } catch (JsonSyntaxException $error) {
            throw Extractor::fail(
                'The package\'s manifest doesn\'t parse as a JSON object: fix it',
                new Diagnostic("not valid JSON: {$error->getMessage()}", $path, $error->jsonLine > 0 ? $error->jsonLine : null),
            );
        } catch (\UnexpectedValueException $error) {
            throw Extractor::fail('The package\'s manifest doesn\'t parse as a JSON object: fix it', new Diagnostic($error->getMessage(), $path));
        }
        $files = $this->request->files();
        sort($files, SORT_STRING);
        $this->sources = Composer::sources($this->manifest, $this->root, $files);
        $autoload = Composer::autoload($this->manifest, 'autoload');
        if ($autoload['directories'] === [] && $autoload['files'] === []) {
            throw Extractor::fail(
                'The package\'s manifest names no autoloaded sources, so there is no API to read: add an autoload section, or set inputs.root to the package\'s directory',
                new Diagnostic('no autoload (psr-4, psr-0, classmap or files) names the package\'s sources', $path),
            );
        }
    }

    /**
     * The parse stage: reads each source's declarations. A source that can't be read or parsed is left out with a
     * warning, and listed in `metadata.unresolved`.
     */
    public function parse(): void
    {
        if ($this->absent) {
            return;
        }
        foreach ($this->sources as $source) {
            try {
                // PHP reads source as bytes: text that isn't UTF-8, in a comment or a string, doesn't stop it.
                $text = Unicode::lossy($this->request->readBytes($source, self::MAX_SOURCE_BYTES));
                $this->parsed[] = new Parsed($source, Parser::declarations(Lexer::tokens($text)));
            } catch (ParseException $error) {
                $this->unreadable($source, $error->sourceLine, $error->reason);
            } catch (\RuntimeException $error) {
                $message = $error->getMessage();
                $at = strpos($message, ': ');
                $this->unreadable($source, null, $at === false ? $message : substr($message, $at + 2));
            }
        }
    }

    /** Leaves `source` out, `line` the line it can't be read at, if known, `reason` why. */
    private function unreadable(string $source, ?int $line, string $reason): void
    {
        $this->request->warn(new Diagnostic("{$source} can't be read, so its declarations are left out: {$reason}", $source, $line));
        $this->unresolved[] = ['source' => $source, 'line' => $line, 'reason' => $reason];
    }

    /**
     * Keeps the declarations `keep` accepts: each namespace's classes, functions and constants, and each class's members,
     * by what they declare (their name, line, doc comment tags and attributes). A class left out takes its members with
     * it.
     *
     * @param callable(Declared): bool $keep
     */
    public function retain(callable $keep): void
    {
        foreach ($this->parsed as $parsed) {
            $parsed->declarations = array_values(array_filter($parsed->declarations, static fn (Declaration $declaration): bool => $keep($declaration->declared())));
            foreach ($parsed->declarations as $declaration) {
                if ($declaration->item instanceof ClassLike) {
                    $declaration->item->members = array_values(array_filter(
                        $declaration->item->members,
                        static fn (Method|Property|ClassConstant|EnumCase $member): bool => $keep($member->declared),
                    ));
                }
            }
        }
    }

    /**
     * The declarations stage: writes the public declarations in `namespaces` (every one when it names none), and the
     * protected members of the classes that can be extended, as `api/v0`, leaving out `@internal` ones. A declaration
     * declared again is warned of; the first, by path, is shown.
     *
     * @param list<string> $namespaces
     *
     * @throws ExtractorFailedException a namespace isn't one
     */
    public function declare(array $namespaces): void
    {
        Options::checkNamespaces($namespaces);
        if ($this->absent) {
            return;
        }
        $builder = new Builder();
        foreach ($this->parsed as $parsed) {
            $builder->declarations($parsed->path, $parsed->declarations, $namespaces);
        }
        foreach ($builder->duplicates as [$path, $line, $id]) {
            $this->request->warn(new Diagnostic("{$id} is declared again; the first declaration, by path, is shown", $path, $line));
        }
        [$this->entities, $this->relationships] = $builder->build();
        $metadata = [
            'ecosystem' => self::ECOSYSTEM,
            'analysis' => self::ANALYSIS,
            'sources' => Composer::sourceRoots($this->manifest, $this->root),
            'files' => count($this->sources),
        ];
        $name = $this->manifest->name ?? null;
        if (is_string($name)) {
            $metadata['package'] = $name;
        }
        if ($this->unresolved !== []) {
            $metadata['unresolved'] = $this->unresolved;
        }
        $this->metadata = $metadata;
    }

    /**
     * The extraction: absent for a revision without the package, else its public API.
     *
     * @return array<string, mixed>
     */
    public function extraction(): array
    {
        if ($this->absent) {
            return ['schema' => self::SCHEMA, 'entities' => [], 'relationships' => [], 'metadata' => ['ecosystem' => self::ECOSYSTEM]];
        }

        return [
            'schema' => self::SCHEMA,
            'entities' => $this->entities,
            'relationships' => $this->relationships,
            'metadata' => $this->metadata,
            'presence' => 'present',
        ];
    }
}
