<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/** How a resource's routes are named: by its name (`$base` and `$each` empty), by another base name, or one by one. */
final readonly class ResourceNames
{
    /** @param array<array-key, string> $each each action's name, by action */
    private function __construct(public ?string $base = null, public ?array $each = null) {}

    /** By the resource's name: `photos.index`. */
    public static function default(): self
    {
        return new self();
    }

    /** By another base name: `names('pictures')` names `pictures.index`. */
    public static function base(string $base): self
    {
        return new self($base);
    }

    /** @param array<array-key, string> $each */
    public static function each(array $each): self
    {
        return new self(null, $each);
    }

    /** The name of `action`'s route, for the base name `base`. */
    public function name(string $base, string $action): string
    {
        if ($this->each !== null && array_key_exists($action, $this->each)) {
            return $this->each[$action];
        } elseif ($this->base !== null) {
            return "{$this->base}.{$action}";
        }

        return "{$base}.{$action}";
    }
}
