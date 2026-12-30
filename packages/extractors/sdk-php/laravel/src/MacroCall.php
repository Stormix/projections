<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

use GitHubNext\Projections\Laravel\Php\Literal;

/**
 * One call to a macro, as the reader met it. A call that spreads its arguments (`...$options`) isn't one: the reader
 * lists it as unresolved, since which argument is which isn't known.
 */
final readonly class MacroCall
{
    /**
     * @param string $name the method's name, as written
     * @param list<string> $arguments each argument's PHP source, as written and in order: `'price'`, `$name`, `[8, 2]`
     * @param list<?string> $names each argument's name when it is passed by name (`controller: TicketController::class`)
     * @param list<?Literal> $literals each argument's literal value, when it has one the reader can evaluate
     */
    public function __construct(public string $name, public array $arguments, public array $names, public array $literals) {}

    /**
     * Which argument is the macro's parameter `name`, the one at `index` in its signature, as PHP binds them: the
     * argument passed by that name, or else the positional one at `index`.
     */
    public function position(int $index, string $name): ?int
    {
        $named = array_search($name, $this->names, true);
        if ($named !== false) {
            return $named;
        }

        return array_key_exists($index, $this->names) && $this->names[$index] === null ? $index : null;
    }

    /** The PHP source of the macro's parameter `name`, the one at `index` in its signature (`position`). */
    public function argument(int $index, string $name): ?string
    {
        $position = $this->position($index, $name);

        return $position === null ? null : $this->arguments[$position] ?? null;
    }

    /**
     * The macro's parameter `name`, the one at `index` in its signature, as text: a string or number written
     * literally, or a variable the reader knows.
     */
    public function text(int $index, string $name): ?string
    {
        $position = $this->position($index, $name);

        return $position === null ? null : ($this->literals[$position] ?? null)?->toText();
    }
}
