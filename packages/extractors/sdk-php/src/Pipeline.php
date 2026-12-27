<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Named stages over one shared context, run in order: what an extractor library runs, which a team composes with
 * stages of its own (`before`, `after`, `replace`, `without`), each returning a new pipeline. A pipeline with two
 * stages of one name, or an operation on a stage it doesn't have, fails before any stage runs.
 *
 * @template C
 */
final readonly class Pipeline
{
    /** @var list<Stage<C>> Its stages, in the order they run. */
    public array $stages;

    /**
     * A pipeline of `stages`, in order.
     *
     * @param Stage<C> ...$stages
     *
     * @throws \InvalidArgumentException two have one name
     */
    public function __construct(Stage ...$stages)
    {
        $stages = array_values($stages);
        $names = [];
        foreach ($stages as $stage) {
            if (isset($names[$stage->name])) {
                throw new \InvalidArgumentException(Words::say(Messages::STAGE_DUPLICATE, [
                    'name' => $stage->name,
                    'stages' => self::listed($stages),
                ]));
            }
            $names[$stage->name] = true;
        }
        $this->stages = $stages;
    }

    /**
     * A new pipeline with `add` before the stage named `name`.
     *
     * @param Stage<C> ...$add
     *
     * @return self<C>
     *
     * @throws \InvalidArgumentException it has no such stage, or would have a name twice
     */
    public function before(string $name, Stage ...$add): self
    {
        $index = $this->index($name, 'before');

        return new self(...array_slice($this->stages, 0, $index), ...array_values($add), ...array_slice($this->stages, $index));
    }

    /**
     * A new pipeline with `add` after the stage named `name`.
     *
     * @param Stage<C> ...$add
     *
     * @return self<C>
     *
     * @throws \InvalidArgumentException it has no such stage, or would have a name twice
     */
    public function after(string $name, Stage ...$add): self
    {
        $index = $this->index($name, 'after') + 1;

        return new self(...array_slice($this->stages, 0, $index), ...array_values($add), ...array_slice($this->stages, $index));
    }

    /**
     * A new pipeline with `stage` in place of the one named `name`.
     *
     * @param Stage<C> $stage
     *
     * @return self<C>
     *
     * @throws \InvalidArgumentException it has no such stage, or would have a name twice
     */
    public function replace(string $name, Stage $stage): self
    {
        $index = $this->index($name, 'in place of');

        return new self(...array_slice($this->stages, 0, $index), ...[$stage], ...array_slice($this->stages, $index + 1));
    }

    /**
     * A new pipeline without the stage named `name`.
     *
     * @return self<C>
     *
     * @throws \InvalidArgumentException it has no such stage
     */
    public function without(string $name): self
    {
        $index = $this->index($name, 'without');

        return new self(...array_slice($this->stages, 0, $index), ...array_slice($this->stages, $index + 1));
    }

    /**
     * Runs each stage over `context`, in order.
     *
     * @param C $context
     *
     * @throws StageFailedException a stage failed, with its error as the previous one
     */
    public function run(mixed $context): void
    {
        foreach ($this->stages as $stage) {
            try {
                ($stage->run)($context);
            } catch (\Throwable $error) {
                throw new StageFailedException($stage->name, $error);
            }
        }
    }

    /** Where the stage named `name` is; `place` says where an operation put a stage, for the message when there is none. */
    private function index(string $name, string $place): int
    {
        foreach ($this->stages as $index => $stage) {
            if ($stage->name === $name) {
                return $index;
            }
        }
        throw new \InvalidArgumentException(Words::say(Messages::STAGE_MISSING, [
            'place' => $place,
            'name' => $name,
            'stages' => self::listed($this->stages),
        ]));
    }

    /** @param list<Stage<C>> $stages */
    private static function listed(array $stages): string
    {
        return implode(', ', array_map(static fn (Stage $stage): string => $stage->name, $stages));
    }
}
