<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** What a class-like declaration is. */
enum ClassKind: string
{
    case Class_ = 'class';
    case Interface = 'interface';
    case Trait = 'trait';
    case Enum = 'enum';

    /** The kind the lowercase keyword `keyword` declares, if it declares one. */
    public static function named(string $keyword): ?self
    {
        return self::tryFrom($keyword);
    }

    /** Its keyword. */
    public function keyword(): string
    {
        return $this->value;
    }
}
