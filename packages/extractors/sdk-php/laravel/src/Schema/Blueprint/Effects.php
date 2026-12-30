<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Blueprint;

use GitHubNext\Projections\Laravel\Schema\Table;

/**
 * What a Blueprint callback does to the table as a whole, applied once it has run, and the table it started from.
 *
 * @internal
 */
final class Effects
{
    public bool $drop = false;

    public ?string $rename = null;

    /**
     * @param ?Table $before the table as it was before the callback, which its `Schema::has*` conditions query: Laravel
     *     runs the callback before it builds the Blueprint's SQL, so they see none of its commands; null while it creates
     *     the table
     */
    public function __construct(public readonly ?Table $before) {}

    /** Notes that the callback drops the table; nothing stops it applying. */
    public function dropped(): null
    {
        $this->drop = true;

        return null;
    }
}
