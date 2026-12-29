<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/**
 * What a declaration's doc comment says about its API: `@deprecated` (with its text), `@internal` and `@api`, which the
 * built-in reads, and every tag's name, for a team's own (`@experimental`).
 */
final class Doc
{
    /**
     * @param list<string> $tags every tag's name, without its `@`, in the order the comment writes them
     */
    public function __construct(
        public ?string $deprecated = null,
        public bool $internal = false,
        public bool $api = false,
        public array $tags = [],
    ) {}

    /** The tags of a doc comment (`/** … *\/`), each at the start of a line after its `*`; none without a comment. */
    public static function read(?string $comment): self
    {
        $doc = new self();
        if ($comment === null) {
            return $doc;
        }
        $body = Unicode::stripAllEnd(Unicode::stripAll($comment, '/**'), '*/');
        foreach (explode("\n", $body) as $line) {
            $line = Unicode::trim(Unicode::stripAll(Unicode::trim($line), '*'));
            if (!str_starts_with($line, '@')) {
                continue;
            }
            $tag = substr($line, 1);
            $split = Unicode::firstWhitespace($tag);
            [$name, $rest] = $split === null ? [$tag, ''] : [substr($tag, 0, $split[0]), substr($tag, $split[0] + $split[1])];
            $doc->tags[] = $name;
            if ($name === 'deprecated') {
                $doc->deprecated = Unicode::trim($rest);
            } elseif ($name === 'internal') {
                $doc->internal = true;
            } elseif ($name === 'api') {
                $doc->api = true;
            }
        }

        return $doc;
    }
}
