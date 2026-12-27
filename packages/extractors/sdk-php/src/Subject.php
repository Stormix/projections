<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * What the extractor found of its subject: `Request::subjectExists` and `Request::subjectMatches` record each anchor
 * they check, and `Request::finish` reports it as the extraction's `presence` and `missingInputs`, as every SDK does.
 *
 * @internal
 */
final class Subject
{
    /** Whether any anchor was checked. */
    private bool $checked = false;

    /** Whether any anchor checked exists. */
    private bool $found = false;

    /** @var array<string, true> The anchors checked that don't exist. */
    private array $missing = [];

    /** Records that the anchor `name` was checked, and whether it `exists`. */
    public function record(string $name, bool $exists): void
    {
        $this->checked = true;
        $this->found = $this->found || $exists;
        if (!$exists) {
            $this->missing[$name] = true;
        }
    }

    /**
     * `document`, an extraction as the protocol writes it, with what was found of the subject: the anchors it lacks
     * are missing inputs when none exists, or when the extraction reports itself absent; and when any was checked and
     * the extraction doesn't report its presence itself, its presence, `absent` when none exists, which fails when it
     * has items.
     *
     * @throws \InvalidArgumentException the subject is absent, but the extraction has items
     */
    public function report(\stdClass $document): \stdClass
    {
        if ($this->missing !== [] && (!$this->found || ($document->presence ?? null) === 'absent')) {
            $given = $document->missingInputs ?? null;
            // A missingInputs that isn't a list of strings is left as given, for Projections to report.
            if ($given === null || (is_array($given) && array_is_list($given) && array_filter($given, 'is_string') === $given)) {
                $document->missingInputs = Order::bytes([...($given ?? []), ...array_map('strval', array_keys($this->missing))]);
            }
        }
        if ($this->checked && !property_exists($document, 'presence')) {
            if (!$this->found && ($document->entities !== [] || $document->relationships !== [])) {
                throw new \InvalidArgumentException(Words::say(Messages::SUBJECT_ABSENT_WITH_ITEMS, [
                    'missing' => implode(', ', Order::bytes(array_map('strval', array_keys($this->missing)))),
                ]));
            }
            $document->presence = $this->found ? 'present' : 'absent';
        }

        return $document;
    }

    /**
     * `anchor` as an anchor's name: without a leading `./` or a trailing `/`, and `''` for the project itself, which
     * only a path anchor may name.
     *
     * @throws \InvalidArgumentException it is blank, or leaves the project
     */
    public static function anchorName(mixed $anchor, bool $glob): string
    {
        $invalid = Words::say(Messages::ANCHOR_INVALID, ['anchor' => Words::quoted($anchor)]);
        if (!is_string($anchor) || Text::blank($anchor)) {
            throw new \InvalidArgumentException($invalid);
        }
        if (str_starts_with($anchor, '/') || in_array('..', explode('/', $anchor), true)) {
            throw new \InvalidArgumentException(Words::say(Messages::ANCHOR_OUTSIDE_PROJECT, ['anchor' => Words::quoted($anchor)]));
        }
        $name = $anchor;
        while (str_starts_with($name, './')) {
            $name = substr($name, 2);
        }
        $name = rtrim($name, '/');
        if ($name === '' || $name === '.') {
            if ($glob) {
                throw new \InvalidArgumentException($invalid);
            }
            return '';
        }

        return $name;
    }

    /**
     * Why the anchor `name` is outside a declared scope, or null when it isn't. It is in the scope when `scope` or
     * `declaredScope` holds it, the latter matched as the runner matches its globs, so an anchor a glob declares is
     * absent at a revision that lacks it. A pattern with a wildcard is matched within the listed scope instead: the
     * scope can't tell a pattern whose files the revision lacks from one outside it.
     *
     * @param list<string>|null $scope
     * @param list<string>|null $declared
     */
    public static function outsideScope(string $name, string $project, ?array $scope, ?array $declared, bool $glob): ?string
    {
        if ($name === '' || $scope === null || ($glob && strpbrk($name, '*?') !== false)) {
            return null;
        }
        $path = $project === '' ? $name : "{$project}/{$name}";
        if (self::inScope($scope, $path)) {
            return null;
        }
        if ($declared !== null && ScopeGlob::withinDeclared($declared, $path)) {
            return null;
        }

        return Words::say(Messages::ANCHOR_OUTSIDE_SCOPE, [
            'anchor' => Words::quoted($path),
            'scope' => implode(', ', $declared ?? $scope),
        ]);
    }

    /**
     * Whether a repository-relative `path` is within `scope`, the listed one, when there is one.
     *
     * @param list<string>|null $scope
     */
    public static function inScope(?array $scope, string $path): bool
    {
        if ($scope === null) {
            return true;
        }
        foreach ($scope as $entry) {
            if ($path === $entry || str_starts_with($path, "{$entry}/")) {
                return true;
            }
        }

        return false;
    }

    /**
     * `pattern`, an anchor's glob, as a regular expression: `*` within a folder, `**` across folders, `**` and a `/`
     * any folders, `?` one character, as the Rust SDK reads one.
     */
    public static function glob(string $pattern): string
    {
        $expression = '';
        $characters = preg_split('//u', $pattern, -1, PREG_SPLIT_NO_EMPTY) ?: str_split($pattern);
        for ($index = 0, $count = count($characters); $index < $count; $index++) {
            $character = $characters[$index];
            if ($character === '*' && ($characters[$index + 1] ?? null) === '*') {
                $index++;
                if (($characters[$index + 1] ?? null) === '/') {
                    $index++;
                    $expression .= '(?:.*/)?';
                } else {
                    $expression .= '.*';
                }
            } elseif ($character === '*') {
                $expression .= '[^/]*';
            } elseif ($character === '?') {
                $expression .= '[^/]';
            } else {
                $expression .= preg_quote($character, '~');
            }
        }

        return "~^{$expression}\\z~u";
    }

    /** Whether the anchor glob `expression` (`glob`'s) matches `file`. */
    public static function matches(string $expression, string $file): bool
    {
        return preg_match($expression, $file) === 1;
    }
}
