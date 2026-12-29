<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

use GitHubNext\Projections\Extractor\Schema\Extraction;
use GitHubNext\Projections\Extractor\Schema\Repository;
use GitHubNext\Projections\Extractor\Schema\Request as Message;

/**
 * The extractor request the runner sent, and what the extractor reports beside its extraction: the projection's
 * definition and inputs, the examined revision's directory and files, the subject's anchors, warnings, and tools run
 * in the runner's supervision. `Extractor::run` reads it on stdin and gives it to the extractor.
 */
final class Request
{
    /** The mode in which the runner gives the revision as Git objects, with nothing on disk. */
    private const string GIT_OBJECTS = 'git-objects';

    /** @var list<Diagnostic> The warnings reported, at most `Contract::MAX_WARNINGS`. */
    private array $warnings = [];

    private readonly Subject $subject;

    /** @var resource|null Where warnings are written: `Extractor::run`'s stderr, else this process's. */
    private $log = null;

    /** The most `readBytes` reads unless told otherwise: 32 MiB, as the Rust and C# SDKs read. */
    public const int MAX_READ_BYTES = 32 * 1024 * 1024;

    /** @var list<string>|null The project's files, once listed. */
    private ?array $listing = null;

    /** @var array<string, true>|null The revision's own files and declared build outputs, repository-relative, once listed. */
    private ?array $revisionFiles = null;

    /** The examined commit's Git objects, in `git-objects` mode, opened once. */
    private ?GitTree $gitTree = null;

    /** @var array{list<string>, array<string, true>}|null The declared scope, and its entries as `/`-separated paths. */
    private ?array $scopeIndex = null;

    private function __construct(private readonly Message $message)
    {
        $this->subject = new Subject();
    }

    /**
     * The extractor request on stdin, checked: one this SDK speaks.
     *
     * @throws \RuntimeException there is no request on stdin (it is a terminal)
     * @throws \InvalidArgumentException the request is too large, isn't JSON or a JSON object, or speaks another protocol version
     */
    public static function readStdin(): self
    {
        return self::readStream(STDIN);
    }

    /**
     * The extractor request in `stream`, checked as `readStdin` checks it.
     *
     * @param resource $stream
     *
     * @throws \RuntimeException there is no request in it (it is a terminal)
     * @throws \InvalidArgumentException the request is too large, isn't JSON or a JSON object, or speaks another protocol version
     */
    public static function readStream($stream): self
    {
        if (stream_isatty($stream)) {
            throw new \RuntimeException(Messages::NO_REQUEST);
        }

        return self::read(RequestReader::bounded($stream));
    }

    /**
     * The extractor request `json`, checked as `readStdin` checks it.
     *
     * @throws \InvalidArgumentException the request isn't JSON or a JSON object, or speaks another protocol version
     */
    public static function read(string $json): self
    {
        return new self(Message::fromJson(RequestReader::message($json)));
    }

    /** The request as the protocol's types read it: every field this SDK knows, typed. */
    public function message(): Message
    {
        return $this->message;
    }

    // The accessors.

    private function repository(): Repository
    {
        return $this->message->repository;
    }

    /** The definition's project, relative to the repository's root and `/`-separated; `''` for the root. */
    public function project(): string
    {
        return $this->repository()->project ?? '';
    }

    /**
     * The examined revision's root directory (`repository.root`).
     *
     * @throws \RuntimeException the request has none, as when the runner gives the revision as Git objects
     */
    public function repositoryRoot(): string
    {
        $root = $this->repository()->root;
        if ($root === null || $root === '') {
            throw new \RuntimeException(Messages::NO_ROOT);
        }

        return $root;
    }

    /**
     * The project's directory in the examined revision: read its files here, and give evidence relative to it.
     *
     * @throws \RuntimeException the request has no `repository.root`
     */
    public function root(): string
    {
        return self::within($this->repositoryRoot(), $this->project());
    }

    /** The project's directory where its dependencies (Composer's `vendor`) are installed, or null when there is none. */
    public function checkout(): ?string
    {
        $checkout = $this->repository()->checkout;

        return $checkout === null || $checkout === '' ? null : self::within($checkout, $this->project());
    }

    /**
     * The custom extractor's own cache directory for its projection, kept across runs and revisions for what it builds
     * and downloads, never its extractions; null for a built-in and under container isolation.
     */
    public function cacheDirectory(): ?string
    {
        $directory = $this->message->cache?->directory;

        return $directory === null || $directory === '' ? null : $directory;
    }

    /** The projection's ID. */
    public function id(): string
    {
        return $this->message->projection->id;
    }

    /** The projection's definition, as decoded JSON. */
    public function definition(): object
    {
        $definition = $this->message->projection->definition;

        return is_object($definition) ? $definition : (object) $definition;
    }

    /** The definition's `inputs`, as decoded JSON: an empty object when it has none. */
    public function inputs(): object
    {
        $inputs = $this->definition()->inputs ?? null;

        return $inputs instanceof \stdClass ? $inputs : new \stdClass();
    }

    /** Whether the run is trusted (`--trust`). */
    public function trusted(): bool
    {
        return $this->message->capabilities->trusted;
    }

    /** `project`'s directory under `directory`, with the platform's separator unless it ends with one. */
    private static function within(string $directory, string $project): string
    {
        if ($project === '') {
            return $directory;
        }
        $joined = str_replace('/', DIRECTORY_SEPARATOR, $project);
        $separated = str_ends_with($directory, '/') || (DIRECTORY_SEPARATOR === '\\' && str_ends_with($directory, '\\'));

        return $separated ? $directory . $joined : $directory . DIRECTORY_SEPARATOR . $joined;
    }

    // The revision's files.

    /**
     * The project's files in the examined revision: project-relative, `/`-separated and in byte order, only those in
     * `repository.scope` when it declares one. They are the revision's own files, what Git lists for it (a commit's
     * tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
     * definition declares (`repository.buildOutputs`), even where Git ignores it. The runner lists them before any
     * prepare step runs, so installed dependencies and generated files are never among them, though they stay on disk
     * to read by path. List the revision's files with this rather than walking `root()` or running `git ls-files`
     * yourself, which fails in a copy.
     *
     * @return list<string>
     */
    public function files(): array
    {
        // Listed from the repository's root, so a revision from before a nested project existed has no files in it.
        $names = [...$this->own(), ...($this->repository()->buildOutputs ?? [])];
        $prefix = $this->project() === '' ? '' : $this->project() . '/';
        $files = [];
        foreach ($names as $path) {
            if (str_starts_with($path, $prefix) && Subject::inScope($this->repository()->scope, $path)) {
                $files[] = substr($path, strlen($prefix));
            }
        }

        return Order::bytes($files);
    }

    /** @return list<string> */
    private function listing(): array
    {
        return $this->listing ??= $this->files();
    }

    /**
     * The revision's own files: the runner's listing, else a copy walked or what Git lists.
     *
     * @return list<string>
     */
    private function own(): array
    {
        $repository = $this->repository();
        if ($repository->files !== null) {
            return RevisionFiles::listed($repository->files->file);
        } elseif ($repository->mode === self::GIT_OBJECTS) {
            return $this->gitTree()->files();
        } elseif ($repository->mode === 'materialized') {
            return RevisionFiles::walked($this->repositoryRoot());
        } else {
            return RevisionFiles::gitListed($this->repositoryRoot());
        }
    }

    /** The examined commit's Git objects (`repository.git`), opened when first needed. */
    private function gitTree(): GitTree
    {
        $git = $this->repository()->git;

        return $this->gitTree ??= new GitTree($git?->directory ?? '', $git?->tree ?? '', $this->log);
    }

    // Paths and reading files.

    /**
     * `relative`, a path in the project, as a repository-relative `/`-separated path: `..` may leave the project, but
     * never the repository.
     *
     * @throws ExtractorInputException the path leaves the repository
     */
    public function repositoryPath(string $relative): string
    {
        return RepositoryPaths::join($this->project(), $relative);
    }

    /**
     * Where `relative`, a path in the project, is on disk: in the revision's directory, reached through directories
     * alone, never a symbolic link, and existing unless `allowMissing`. Use it for a directory to run a tool in; read
     * files with `readBytes` or `readText`.
     *
     * @throws ExtractorInputException the path leaves the repository, traverses a link, or doesn't exist
     */
    public function resolvePath(string $relative, bool $allowMissing = false): string
    {
        return RepositoryPaths::resolve($this->repositoryRoot(), $this->repositoryPath($relative), $allowMissing, $relative);
    }

    /**
     * The bytes of `relative`, a file of the revision (a path in the project), at most `maxBytes`. It is never read
     * through a symbolic link, and only when it is one of the revision's own files: within the declared scope, and among
     * its files (a file Git ignores in a checkout isn't one). A commit the runner gives as Git objects
     * (`repository.mode` `git-objects`), with nothing on disk, is read from them: a symbolic link is listed but never
     * read, and a submodule isn't a file. When the runner gave a copy of the revision's files with no links in it
     * (`repository.linkFree.root`), the file is read there by its path, on every platform; one the copy left out, a link
     * or a special file, reads as absent.
     *
     * @throws ExtractorInputException the path is refused, saying why
     * @throws \RuntimeException the file can't be read, or holds more than `maxBytes`
     */
    public function readBytes(string $relative, int $maxBytes = self::MAX_READ_BYTES): string
    {
        $normalized = $this->repositoryPath($relative);
        $this->requireScope($normalized, $relative);
        $objects = $this->repository()->mode === self::GIT_OBJECTS;
        $copy = $objects ? null : $this->linkFreeRoot();
        // A link is refused before the listing is read, so the refusal says why; Git objects refuse one when read, and
        // the runner's copy with no links in it holds none, whatever the checkout holds now.
        if (!$objects && $copy === null) {
            RepositoryPaths::resolve($this->repositoryRoot(), $normalized, false, $relative);
        }
        $this->revisionFiles ??= array_fill_keys(
            array_map(static fn (string $name): string => implode('/', RepositoryPaths::segments($name)), [...$this->own(), ...($this->repository()->buildOutputs ?? [])]),
            true,
        );
        if (!isset($this->revisionFiles[$normalized])) {
            throw new ExtractorInputException(
                "{$normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)",
                $relative,
            );
        }
        if ($objects) {
            return $this->gitTree()->read($normalized, $maxBytes);
        } elseif ($copy !== null) {
            return RepositoryPaths::readCopied($copy, $normalized, $maxBytes, $relative);
        }

        return RepositoryPaths::readBeneath($this->repositoryRoot(), $normalized, $maxBytes, $relative);
    }

    /**
     * The runner's copy of the revision's files with no link in it (`repository.linkFree.root`), which it gives where the
     * definition's `extractor.linkFree` names this operating system (decision 0072); null when it gave none.
     *
     * @throws \RuntimeException the copy's path isn't absolute
     */
    private function linkFreeRoot(): ?string
    {
        $root = $this->repository()->linkFree?->root;
        if ($root === null || $root === '') {
            return null;
        } elseif (!self::absolute($root)) {
            throw new \RuntimeException("The extractor request's repository.linkFree.root must be absolute, not {$root}");
        }

        return $root;
    }

    /**
     * Whether `path` is absolute on this platform: from `/` elsewhere; on Windows, from a drive's root (`C:\`) or a
     * share (`\\server\share`), never one that depends on the current drive (`\copy`) or its directory (`C:copy`).
     */
    private static function absolute(string $path): bool
    {
        if (PHP_OS_FAMILY !== 'Windows') {
            return str_starts_with($path, '/');
        }

        return preg_match('~^(?:[A-Za-z]:[\\\\/]|[\\\\/]{2}[^\\\\/])~', $path) === 1;
    }

    /**
     * `relative`, a UTF-8 file of the revision (a path in the project, at most `MAX_READ_BYTES`), read as `readBytes`
     * reads it. A leading byte order mark is kept.
     *
     * @throws ExtractorInputException the path is refused, saying why
     * @throws \RuntimeException the file can't be read, is too large, or isn't UTF-8
     */
    public function readText(string $relative): string
    {
        $bytes = $this->readBytes($relative);
        if (preg_match('//u', $bytes) !== 1) {
            throw new \RuntimeException("Cannot read UTF-8 extractor input {$relative}");
        }

        return $bytes;
    }

    /**
     * Refuses `normalized` (`relative`, as the extractor gave it) outside a declared scope. A scope's globs can list
     * thousands of paths: indexed once, each read checks the path and its parents.
     */
    private function requireScope(string $normalized, string $relative): void
    {
        $scope = $this->repository()->scope;
        if ($scope === null) {
            return;
        }
        if ($this->scopeIndex === null || $this->scopeIndex[0] !== $scope) {
            $entries = array_map(static fn (string $entry): string => implode('/', array_filter(explode('/', $entry), static fn (string $part): bool => $part !== '' && $part !== '.')), $scope);
            $this->scopeIndex = [$scope, array_fill_keys($entries, true)];
        }
        $parts = explode('/', $normalized);
        for ($end = 1; $end <= count($parts); $end++) {
            if (isset($this->scopeIndex[1][implode('/', array_slice($parts, 0, $end))])) {
                return;
            }
        }
        throw new ExtractorInputException(
            "The extractor read {$normalized}, outside its declared scope (" . implode(', ', $scope) . "); declare it in the definition's scope",
            $relative,
        );
    }

    // The subject's anchors.

    /**
     * Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema file),
     * is one of the project's `files()` or a folder holding some. One that isn't is a missing input when no anchor
     * exists, and `finish` reports the subject's `presence`: `absent` when no anchor checked exists (the extraction must
     * then have no items), else `present`. Don't check inputs whose absence leaves the subject in place this way.
     *
     * @throws \InvalidArgumentException the anchor is blank, outside the project, or outside the declared scope
     */
    public function subjectExists(string $path): bool
    {
        $name = Subject::anchorName($path, false);
        $this->requireInScope($name, false);
        $exists = $name === '';
        foreach ($exists ? [] : $this->listing() as $file) {
            if ($file === $name || str_starts_with($file, "{$name}/")) {
                $exists = true;
                break;
            }
        }
        $this->subject->record($name, $exists);

        return $exists;
    }

    /**
     * `subjectExists` for a glob anchor: whether `pattern` (`*` within a folder, `**` across folders, `?` one character)
     * matches one of the project's `files()`. One that matches none is a missing input when no anchor exists. Like a
     * path anchor, a pattern without a wildcard outside a declared scope is an error; one with a wildcard is matched
     * within the scope.
     *
     * @throws \InvalidArgumentException the anchor is blank, outside the project, or a literal outside the declared scope
     */
    public function subjectMatches(string $pattern): bool
    {
        $name = Subject::anchorName($pattern, true);
        $this->requireInScope($name, true);
        $matches = $this->matching($name);
        $this->subject->record($name, $matches);

        return $matches;
    }

    /**
     * `subjectMatches` for alternative globs an extractor discovers its subject with when its inputs don't name it,
     * such as `**` + `/composer.json` and `**` + `/composer.lock`: whether any matches one of the project's `files()`.
     * Those that match are the anchors, so an alternative the revision doesn't use isn't recorded as missing; when none
     * matches, every one is. An alternative without a wildcard outside a declared scope isn't one this extractor can
     * check, so it is left out, and it is an error only when every one is.
     *
     * @param list<string> $patterns
     *
     * @throws \InvalidArgumentException an anchor is blank or outside the project, or every one is outside the scope
     */
    public function subjectMatchesAny(array $patterns): bool
    {
        $alternatives = [];
        foreach ($patterns as $pattern) {
            while (is_string($pattern) && str_starts_with($pattern, './')) {
                $pattern = substr($pattern, 2);
            }
            $alternatives[] = is_string($pattern) ? rtrim($pattern, '/') : $pattern;
        }
        $reachable = array_values(array_filter(
            $alternatives,
            fn (mixed $pattern): bool => Subject::outsideScope(
                Subject::anchorName($pattern, true),
                $this->project(),
                $this->repository()->scope,
                $this->repository()->declaredScope,
                true,
            ) === null,
        ));
        $alternatives = $reachable === [] ? $alternatives : $reachable;
        $matching = array_values(array_filter($alternatives, fn (string $pattern): bool => $this->matching($pattern)));
        foreach ($matching === [] ? $alternatives : $matching as $pattern) {
            $this->subjectMatches($pattern);
        }

        return $matching !== [];
    }

    /** Whether the anchor glob `name` matches one of the project's files. */
    private function matching(string $name): bool
    {
        $expression = Subject::glob($name);
        foreach ($this->listing() as $file) {
            if (Subject::matches($expression, $file)) {
                return true;
            }
        }

        return false;
    }

    /** Refuses the anchor `name` when it is outside a declared scope: the revision's files there aren't listed. */
    private function requireInScope(string $name, bool $glob): void
    {
        $repository = $this->repository();
        $outside = Subject::outsideScope($name, $this->project(), $repository->scope, $repository->declaredScope, $glob);
        if ($outside !== null) {
            throw new \InvalidArgumentException($outside);
        }
    }

    // Warnings, the extraction and failures.

    /**
     * The warnings `warn` reported, at most `Contract::MAX_WARNINGS`.
     *
     * @return list<Diagnostic>
     */
    public function warnings(): array
    {
        return $this->warnings;
    }

    /**
     * Writes this request's warnings to `stderr`, the stream its run writes its errors to.
     *
     * @param resource $stderr
     *
     * @internal
     */
    public function logTo($stderr): void
    {
        $this->log = $stderr;
    }

    /**
     * Reports `warning` about the examined revision without failing: a `Diagnostic`, a message alone, or an array (or
     * decoded JSON object) with a `message` and, where known, its `path` (relative to the project), `line`, `column`
     * and `code`. The extraction is written with it among its `warnings`, which the runner records with the saved
     * extraction's limitations; it is also written to stderr. At most `Contract::MAX_WARNINGS` are kept.
     *
     * @param Diagnostic|string|array<string, mixed>|\stdClass $warning
     *
     * @throws \InvalidArgumentException it has no message, or a field of another type
     */
    public function warn(Diagnostic|string|array|\stdClass $warning): void
    {
        $checked = Diagnostic::from($warning, 'A warning');
        @fwrite($this->log ?? STDERR, 'warning: ' . Text::wellFormed((string) $checked) . "\n");
        if (count($this->warnings) < Contract::MAX_WARNINGS) {
            $this->warnings[] = $checked;
        }
    }

    /**
     * `extraction` as the protocol's JSON, ready to write: its `protocolVersion`, and its `schema` unless it names one
     * (`Contract::DEFAULT_SCHEMA`); its entities and relationships, listed or keyed by ID, listed in order of ID (UTF-16
     * code units, the Engine's order), each checked for its basic shape (an ID, unique across both; an entity's kind
     * and label; a relationship's kind, from and to); its null optional fields left out; and what the extractor found
     * of its subject: the anchors it lacks added to `missingInputs` when none exists or the extraction reports itself
     * `absent`, and, when it checked any and the extraction doesn't report `presence` itself, `presence` (`absent` when
     * none exists, which fails if there are items, else `present`). The runner checks the rest.
     *
     * @param Extraction|array<string, mixed>|\stdClass $extraction an `Extraction`, or its fields
     *
     * @throws \InvalidArgumentException it isn't a well-formed extraction, or the subject is absent but it has items
     */
    public function finish(Extraction|array|\stdClass $extraction): \stdClass
    {
        return $this->subject->report(Normalization::normalize($extraction));
    }

    /**
     * `document`, an extraction `finish` returned, as the protocol's JSON text, with the warnings `warn` reported beside
     * it (the runner takes them off before reading it). In its items' `data` and its `metadata`, each number past
     * JavaScript's safe-integer range (an `int` outside ±(2^53 − 1), an integer-valued `float` of that magnitude, or an
     * `ExactNumber`) is written as an exact number, `{"exactNumber": "<text>"}`, and a real object that looks like one
     * is escaped with `~` ("Exact numbers" and "Reserved forms" in the extractions contract). `document` is unchanged.
     *
     * @throws \InvalidArgumentException it holds a value JSON can't write
     */
    public function encode(\stdClass $document): string
    {
        $written = ExactNumbers::written($document);
        if ($this->warnings !== []) {
            $written->warnings = $this->warnings;
        }
        try {
            return Json::encode($written);
        } catch (\JsonException $error) {
            throw new \InvalidArgumentException("The extraction holds a value JSON can't write ({$error->getMessage()})", 0, $error);
        }
    }

    /**
     * Writes `document`, an extraction `finish` returned, to `output` as `encode` gives it. `Extractor::run` does both,
     * and publishes it where the runner asked for it.
     *
     * @param resource $output
     */
    public function write(\stdClass $document, $output): void
    {
        Publishing::write($output, $this->encode($document));
    }

    /**
     * The failure report for `failure`, with the warnings reported so far:
     * `{"protocolVersion": 0, "failure": {"summary", "first"}, "warnings"}`.
     */
    public function failureReport(ExtractorFailedException $failure): \stdClass
    {
        return Extractor::report($failure, $this->warnings);
    }

    // Tokens.

    /**
     * Estimates how many tokens a language model counts in `text`, with the estimator version and family the
     * definition's `tokens` names (`family` overrides its family). The version is never implicit, so an extraction's
     * estimates are the same in every release.
     *
     * @throws \InvalidArgumentException the definition names no token estimator, or an unknown version or family
     */
    public function estimateTokens(string $text, ?string $family = null): TokenEstimate
    {
        $settings = $this->definition()->tokens ?? null;
        $estimator = $settings instanceof \stdClass ? ($settings->estimator ?? null) : null;
        if (!is_string($estimator)) {
            throw new \InvalidArgumentException(Words::say(Messages::TOKENS_NEED_ESTIMATOR, ['function' => 'Request::estimateTokens()']));
        }
        $named = $settings->family ?? null;

        return Tokens::estimate($text, $estimator, $family ?? (is_string($named) ? $named : null));
    }

    // Tools.

    /**
     * The most a tool may write to stdout: what the extractor itself may write, the definition's
     * `execution.maxOutputBytes` (`Contract::DEFAULT_STDOUT` unless it says otherwise, never more than
     * `Contract::MAX_STDOUT`).
     */
    public function maxToolOutput(): int
    {
        return ToolEnvironment::maxOutput($this->definition());
    }

    /**
     * The names of the environment variables the definition grants its tools (`execution.environment`).
     *
     * @return list<string>
     *
     * @throws \UnexpectedValueException `execution.environment` isn't an array of names
     */
    public function grantedVariables(): array
    {
        return ToolEnvironment::granted($this->definition());
    }

    /**
     * The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`, the temporary
     * directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and user
     * folder stand-ins) plus each of `names` (by default the definition's grants) this process has, all with this
     * process's values.
     *
     * @param list<string>|null $names
     *
     * @return array<string, string>
     */
    public function toolEnvironment(?array $names = null): array
    {
        return ToolEnvironment::of($names ?? $this->grantedVariables());
    }

    /**
     * Fails unless the run is trusted (`--trust`): call it immediately before running ecosystem tools or repository
     * code. `run` calls it unless told the tool runs no repository code.
     *
     * @throws \RuntimeException the run isn't trusted
     */
    public function requireTrust(): void
    {
        if (!$this->trusted()) {
            $id = $this->definition()->id ?? null;
            throw new \RuntimeException((is_string($id) ? $id : 'Extractor') . ' executes ecosystem tools or repository code; review it and pass --trust.');
        }
    }

    /**
     * Runs `tool` (a path, or a name found on `PATH`) with `arguments`, each passed as it is, never through a shell, and
     * waits for it, in the runner's supervision.
     *
     * It checks trust first (unless `requireTrust` is false, for a tool that runs no repository code), and runs in the
     * project's directory unless `directory` names another, with `toolEnvironment()` and `environment` over it, its
     * stdout bounded by `maxToolOutput()` (and `maxStdout`, never more), reading `stdin`. When it fails it throws a
     * `ToolException`, which a failure's summary says only in the SDK's words, led by `purpose`: what the extractor was
     * doing, in your words (`purpose: 'Building the application'` gives `Building the application failed: composer
     * exited with exit code 1`), in either summaries mode. The summary is shared beyond the run's log: you are
     * responsible for `purpose` holding no tool output and no secret. A blank one is none.
     *
     * @param list<string> $arguments
     * @param array<string, string> $environment
     *
     * @throws \RuntimeException the run isn't trusted
     * @throws ToolException the tool didn't start, failed, wrote too much, or wrote stdout that isn't UTF-8
     */
    public function run(
        string $tool,
        array $arguments = [],
        ?string $purpose = null,
        ?string $directory = null,
        string $stdin = '',
        array $environment = [],
        ?int $maxStdout = null,
        bool $requireTrust = true,
    ): ToolOutput {
        if ($requireTrust) {
            $this->requireTrust();
        }
        $extraction = $this->maxToolOutput();
        // The run's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        $capped = $maxStdout !== null && $maxStdout < $extraction;

        return ToolRunner::run(
            $tool,
            array_values($arguments),
            $directory ?? $this->root(),
            $stdin,
            [...$this->toolEnvironment(), ...$environment],
            $capped ? $maxStdout : $extraction,
            $purpose,
            $capped ? $extraction : null,
        );
    }
}
