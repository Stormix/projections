<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A named stage of a pipeline: an operation over the context its stages share, run in the pipeline's order. Its name
 * is its extractor's namespace and its own (`laravel/routes`), public API a team composes its own stages around.
 *
 * @template C
 */
final readonly class Stage
{
    /** What it does over the shared context; what it throws fails the run, naming the stage. */
    public \Closure $run;

    /**
     * @param string $name its name: nonempty, and once in a pipeline
     * @param callable(C): void $run what it does over the shared context
     */
    public function __construct(public string $name, callable $run)
    {
        if ($name === '') {
            throw new \InvalidArgumentException('A stage needs a name');
        }
        $this->run = $run(...);
    }
}
