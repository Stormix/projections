<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a class member is. */
enum MemberKind
{
    /** Its `function` and `modifiers`. */
    case Method;

    /** Its `name`, `default` and `modifiers`. */
    case Property;

    /** Its `name` and `value`. */
    case Constant;

    /** `use Trait;`, an enum case and anything else, by span. */
    case Other;
}
