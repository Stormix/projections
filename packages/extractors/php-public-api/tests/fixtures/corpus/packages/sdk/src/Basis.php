<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * What a generated value was generated from (docs/design/generated-values.md): each part hashed, but those kept
 * verbatim, so equal inputs name the same value and a change says what changed. `Generations` reuses a value the
 * runner's generation store holds for the same declared path and basis.
 */
final class Basis
{
    /** A basis part's name: a letter, then up to 63 letters, digits, `_` or `-`. */
    private const string PART_NAME = '/^[A-Za-z][\w-]{0,63}$/D';

    private function __construct() {}

    /**
     * A basis from what a value was generated from, by part: each hashed (a string as its UTF-8 bytes, anything else as
     * its canonical JSON), except the parts named in `verbatim` (by default `model`), kept as written so a change can
     * say which model replaced which. Put in the source the model read, the prompt (with its examples and parameters)
     * and, when a model change should count, the pinned model ID; never seeds, timestamps or credentials.
     *
     * @param array<string, mixed> $parts
     * @param list<string> $verbatim
     *
     * @return array<string, string>
     *
     * @throws \InvalidArgumentException it has no parts or too many, a part's name isn't one, or a verbatim part isn't a
     *     short nonempty string
     */
    public static function of(array $parts, array $verbatim = ['model']): array
    {
        if ($parts === [] || count($parts) > Contract::MAX_BASIS_PARTS) {
            throw new \InvalidArgumentException(Words::say(Messages::BASIS_PART_COUNT, [
                'maxBasisParts' => Contract::MAX_BASIS_PARTS,
                'count' => count($parts),
            ]));
        }
        $basis = [];
        foreach ($parts as $name => $value) {
            if (!is_string($name) || preg_match(self::PART_NAME, $name) !== 1) {
                throw new \InvalidArgumentException(Words::say(Messages::BASIS_PART_NAME, ['name' => Words::quoted($name)]));
            }
            if (in_array($name, $verbatim, true)) {
                if (!is_string($value) || $value === '' || strlen($value) > Contract::MAX_BASIS_PART_BYTES) {
                    throw new \InvalidArgumentException(Words::say(Messages::BASIS_VERBATIM_PART, [
                        'name' => $name,
                        'maxBasisPartBytes' => Contract::MAX_BASIS_PART_BYTES,
                    ]));
                }
                $basis[$name] = $value;
            } else {
                $basis[$name] = self::sha256(is_string($value) ? $value : CanonicalJson::encode($value));
            }
        }

        return $basis;
    }

    /**
     * A basis's digest: `sha256:` over its canonical JSON. With a declared path, the generation store's key.
     *
     * @param array<string, string> $basis
     */
    public static function digest(array $basis): string
    {
        return self::sha256(CanonicalJson::encode((object) $basis));
    }

    /** `sha256:` and the lowercase hex SHA-256 of `text`'s bytes. */
    public static function sha256(string $text): string
    {
        return 'sha256:' . hash('sha256', $text);
    }
}
