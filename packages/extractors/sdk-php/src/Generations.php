<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Earlier generated values, by declared path and basis: the runner's generation store as this run found it, so a value
 * generated from the same inputs is reused, byte for byte, rather than generated again.
 */
final class Generations
{
    /**
     * @param array<string, mixed> $values each stored value, by its declared path and basis digest (`Generations::key`)
     */
    private function __construct(private readonly array $values) {}

    /**
     * The generation store's snapshot the request names (`generations.file`, JSON Lines of `{path, basis, value}`), or
     * an empty one: the first run, `--regenerate`, or a runner that keeps no store. It never fails a run over the store:
     * an unreadable snapshot is empty, and a damaged line is skipped, its value generated again. A stored value is read
     * back as the extractor held it: each exact number as an `int`, a `float` or an `ExactNumber` (`ExactNumber::parse`)
     * and each escaped key with one `~` less, so writing it again writes what was stored.
     */
    public static function read(Request $request): self
    {
        $file = $request->message()->generations?->file;
        $text = $file === null || $file === '' ? false : @file_get_contents($file);
        $values = [];
        foreach (explode("\n", $text === false ? '' : $text) as $line) {
            if (trim($line) === '') {
                continue;
            }
            try {
                $entry = Json::decode($line);
            } catch (\JsonException) {
                continue;
            }
            if ($entry instanceof \stdClass && is_string($entry->path ?? null) && is_string($entry->basis ?? null) && property_exists($entry, 'value')) {
                // As the extractor wrote it: the store holds what Request::encode wrote ("Reserved forms").
                $values[self::key($entry->path, $entry->basis)] = ExactNumbers::decoded($entry->value);
            }
        }

        return new self($values);
    }

    /** How many values the snapshot holds. */
    public function size(): int
    {
        return count($this->values);
    }

    /**
     * The stored value for a declaration's `path` (its pattern, `*` segments and all) and `basis`, or null.
     *
     * @param array<string, string> $basis
     */
    public function get(string $path, array $basis): mixed
    {
        return $this->values[self::key($path, Basis::digest($basis))] ?? null;
    }

    /**
     * The stored value for `path` and `basis` when there is one; otherwise `produce()`'s, generated now.
     *
     * @param array<string, string> $basis
     * @param callable(): mixed $produce
     */
    public function generate(string $path, array $basis, callable $produce): mixed
    {
        $key = self::key($path, Basis::digest($basis));

        return array_key_exists($key, $this->values) ? $this->values[$key] : $produce();
    }

    /** A stored value's key: its declared path and its basis digest. */
    private static function key(string $path, string $digest): string
    {
        return "{$path}\0{$digest}";
    }
}
