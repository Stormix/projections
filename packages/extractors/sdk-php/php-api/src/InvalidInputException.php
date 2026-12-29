<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** An input that isn't what the built-in reads, saying why in the words the failure's first error gives. */
final class InvalidInputException extends \InvalidArgumentException {}
