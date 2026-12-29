<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** Why the parser can't read a statement, which it then keeps as `StmtKind::Unparsed`. */
final class Unparsed extends \Exception {}
