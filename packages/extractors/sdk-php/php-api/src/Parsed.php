<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** One source file's declarations, as the parse stage reads them. */
final class Parsed
{
    /**
     * @param string $path the file, relative to the project
     * @param list<Declaration> $declarations its declarations, in source order, each with the namespace it is in
     */
    public function __construct(
        public string $path,
        public array $declarations,
    ) {}
}
