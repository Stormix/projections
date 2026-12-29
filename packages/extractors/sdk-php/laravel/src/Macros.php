<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

/**
 * The macros a reader knows, by name: methods a team adds to the router or the Blueprint. A reader that meets a call to
 * a method it doesn't know looks it up here, and reads the PHP the macro expands to in its place, as if written at the
 * call. PHP finds a macro by its exact name, as Laravel's `Macroable` does.
 */
final class Macros
{
    /** @var array<string, Macro> */
    private array $macros = [];

    /** Defines the macro `name`, replacing one of that name, and returns these macros. */
    public function define(string $name, Macro $macro): self
    {
        $this->macros[$name] = $macro;

        return $this;
    }

    /** The macro named `name`. */
    public function get(string $name): ?Macro
    {
        return $this->macros[$name] ?? null;
    }

    public function isEmpty(): bool
    {
        return $this->macros === [];
    }
}
