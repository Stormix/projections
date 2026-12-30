<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/** A declaration and the namespace it is in; the global namespace is empty. */
final class Declaration
{
    public function __construct(
        public string $namespace,
        public ClassLike|FunctionDeclaration|NamespaceConstant $item,
    ) {}

    /** What its item declares. */
    public function declared(): Declared
    {
        return $this->item->declared;
    }
}
