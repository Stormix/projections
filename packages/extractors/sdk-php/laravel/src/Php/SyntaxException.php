<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** Source the lexer can't read: an unterminated string, comment or heredoc, naming its file and line. */
final class SyntaxException extends \RuntimeException {}
