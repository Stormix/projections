<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

use GitHubNext\Projections\PhpApi\Parse\Token;

/** A declaration's visibility. */
enum Visibility: string
{
    case Public = 'public';
    case Protected = 'protected';
    case Private = 'private';

    /** The visibility the keyword `token` names, if it names one. */
    public static function named(?Token $token): ?self
    {
        foreach (self::cases() as $visibility) {
            if ($token?->is($visibility->value)) {
                return $visibility;
            }
        }

        return null;
    }

    /** Its keyword. */
    public function keyword(): string
    {
        return $this->value;
    }
}
