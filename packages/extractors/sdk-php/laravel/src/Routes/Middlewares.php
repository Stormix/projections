<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** Middleware by role and name, each with its entries in declaration order. */
final class Middlewares
{
    /** @var list<Middleware> */
    public array $all = [];

    /**
     * Adds `entries` to the middleware `role` `name`, declared at `source:line` if it's new.
     *
     * @param list<string> $entries
     */
    public function add(string $role, string $name, array $entries, string $source, int $line): void
    {
        foreach ($this->all as $existing) {
            if ($existing->role === $role && $existing->name === $name) {
                array_push($existing->entries, ...$entries);

                return;
            }
        }
        $this->all[] = new Middleware($role, $name, $entries, $source, $line);
    }
}
