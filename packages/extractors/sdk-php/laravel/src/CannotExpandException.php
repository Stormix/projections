<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

/**
 * Why a macro can't expand a call (`money takes the column's name`): what its expansion throws, which the reader lists
 * as the call's unresolved reason.
 */
final class CannotExpandException extends \RuntimeException {}
