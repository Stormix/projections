<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Testing;

/** What `Preservation::compose` returns for an extension's own assertions. */
final readonly class Composition
{
    /**
     * @param \stdClass $builtIn the built-in's extraction, checked and in ID order
     * @param \stdClass $extraction the extension's, checked and in ID order
     * @param list<string> $added the IDs of the items the extension adds, in UTF-16 order
     */
    public function __construct(
        public \stdClass $builtIn,
        public \stdClass $extraction,
        public array $added,
    ) {}
}
