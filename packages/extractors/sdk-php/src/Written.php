<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

use GitHubNext\Projections\Extractor\Domains\Api\WrittenFragment;

/**
 * A declaration's written form (`api/v0`'s `data.written`, docs/design/signature-pieces.md), built a fragment at a time,
 * so `signature()` and `fragments()` come from the same calls and always agree: its text as its language writes it, as
 * ordered fragments that join to exactly `data.signature`.
 */
final class Written
{
    /** @var list<WrittenFragment> */
    private array $fragments = [];

    /**
     * Appends `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind`, and returns this
     * written form, to push the next fragment. Empty text appends nothing.
     *
     * @param string|null $of the JSON Pointer of the `contract` structure it belongs to, or null for none
     * @param 'keyword'|'name'|'parameter'|'label'|'receiver'|'type'|'literal'|'operator'|'separator'|null $kind what it
     *     is, lexically, or null for nothing
     */
    public function push(string $text, ?string $of = null, ?string $kind = null): self
    {
        if ($text !== '') {
            $this->fragments[] = new WrittenFragment(text: $text, of: $of, kind: $kind);
        }

        return $this;
    }

    /** The declaration's text: the fragments' texts joined, `data.signature`. */
    public function signature(): string
    {
        return self::text($this->fragments);
    }

    /**
     * The fragments so far, in order: `data.written`.
     *
     * @return list<WrittenFragment>
     */
    public function fragments(): array
    {
        return $this->fragments;
    }

    /**
     * A written form's text: only the fragments that belong to the structure whose JSON Pointer is `of` (whose `of` is
     * that pointer or one inside it), or every fragment's when `of` is null.
     *
     * @param iterable<WrittenFragment> $fragments the written form's fragments, in order
     */
    public static function text(iterable $fragments, ?string $of = null): string
    {
        $text = '';
        foreach ($fragments as $fragment) {
            if ($of === null || self::belongsTo($fragment->of, $of)) {
                $text .= $fragment->text;
            }
        }

        return $text;
    }

    /** Whether a fragment belonging to `of` belongs to `structure`: that pointer, or one inside it. */
    private static function belongsTo(?string $of, string $structure): bool
    {
        return $of !== null && ($of === $structure || str_starts_with($of, "{$structure}/"));
    }
}
