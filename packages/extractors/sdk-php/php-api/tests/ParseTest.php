<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\PhpApi\ClassConstant;
use GitHubNext\Projections\PhpApi\ClassKind;
use GitHubNext\Projections\PhpApi\ClassLike;
use GitHubNext\Projections\PhpApi\Declaration;
use GitHubNext\Projections\PhpApi\EnumCase;
use GitHubNext\Projections\PhpApi\FunctionDeclaration;
use GitHubNext\Projections\PhpApi\Method;
use GitHubNext\Projections\PhpApi\NamespaceConstant;
use GitHubNext\Projections\PhpApi\Parse\Lexer;
use GitHubNext\Projections\PhpApi\Parse\ParseException;
use GitHubNext\Projections\PhpApi\Parse\Parser;
use GitHubNext\Projections\PhpApi\Parse\Printer;
use GitHubNext\Projections\PhpApi\Parse\Token;
use GitHubNext\Projections\PhpApi\Property;
use GitHubNext\Projections\PhpApi\Visibility;

/** Reading PHP without running it: tokens, declarations, and expressions written back as normalized text. */
final class ParseTest
{
    /** @return list<Declaration> */
    private static function read(string $source): array
    {
        return Parser::declarations(Lexer::tokens($source));
    }

    /** @return list<string> */
    private static function texts(string $source): array
    {
        return array_map(static fn (Token $token): string => $token->text, Lexer::tokens($source));
    }

    private static function written(string $source): string
    {
        return Printer::expression(Lexer::tokens("<?php {$source}"));
    }

    public function testNamesVariablesStringsAndSymbolsAreTokens(): void
    {
        Assert::same(
            ['namespace', 'Acme\\Ledger', ';', 'x', '=', '\\Acme\\make', '(', "'a\\'b'", ',', '"{$y["k"]}"', ')', '?->', 'z', ';'],
            self::texts("<html><?php\nnamespace Acme\\Ledger; // note\n\$x = \\Acme\\make('a\\'b', \"{\$y[\"k\"]}\") ?-> z ?>tail"),
        );
    }

    public function testDocCommentsAttachToTheNextTokenAndAttributesAreNotComments(): void
    {
        $found = Lexer::tokens("<?php\n/** @internal */\n#[Deprecated]\n# comment\nclass A {}");
        Assert::same(['#[', '/** @internal */'], [$found[0]->text, $found[0]->doc]);
        Assert::same(['class', 5], [$found[3]->text, $found[3]->line]);
    }

    public function testHeredocsAndNumbersAreKeptWhole(): void
    {
        $found = self::texts("<?php\nconst A = <<<'EOT'\n  a } b\n  EOT;\nconst B = 1_000.5e-3 + 0xFE;");
        Assert::same("<<<'EOT'\n  a } b\n  EOT", $found[3]);
        Assert::same(['1_000.5e-3', '+', '0xFE', ';'], array_slice($found, 8));
    }

    public function testAnUnclosedStringIsAnErrorNamingItsLine(): void
    {
        Assert::throws(ParseException::class, 'line 3: a string is never closed', fn () => Lexer::tokens("<?php\n\n\$a = 'open"));
    }

    public function testExpressionsAreSpacedTheSameHoweverWritten(): void
    {
        Assert::same("['a' => 1, 'b' => [-2, self::B]]", self::written("[ 'a'=>1,'b' =>[ -2 , self :: B ] ]"));
        Assert::same("new \\Acme\\Clock('utc')", self::written("new  \\Acme\\Clock( 'utc' )"));
        Assert::same("Deprecated(message: 'Use post()', since: '2.0')", self::written("Deprecated( message:'Use post()', since : '2.0')"));
        Assert::same('PHP_INT_MAX - 1 << 2', self::written('PHP_INT_MAX-1<<2'));
        Assert::same('$a ? !$b : (int) $c', self::written('$a ?!$b:(int)$c'));
        Assert::same('(Countable&Traversable)|null', Printer::type(Lexer::tokens('<?php ( Countable & Traversable ) | null')));
    }

    public function testFunctionsInControlBlocksAreReadAndClosuresAreNot(): void
    {
        $found = self::read("<?php\nif (! function_exists('collect')) {\n    /** @deprecated Use Collection::make() */\n    function collect(\$value = []) { return array_map(function (\$x) { return \$x; }, \$value); }\n}\n\$f = function () {};\nfunction &refs(): array { static \$a = []; return \$a; }\n");
        Assert::same(['collect', 'refs'], array_map(static fn (Declaration $declaration): string => $declaration->declared()->name, $found));
        [$collect, $refs] = [$found[0]->item, $found[1]->item];
        Assert::same(true, $collect instanceof FunctionDeclaration && $refs instanceof FunctionDeclaration);
        Assert::same(['Use Collection::make()', 4], [$collect->declared->doc->deprecated, $collect->declared->line]);
        Assert::same(true, $refs->callable->byReference);
    }

    public function testNamespacesClassesAndMembersAreReadWithTheirModifiers(): void
    {
        $found = self::read(<<<'PHP'
            <?php
            declare(strict_types=1);
            namespace Acme\Ledger;

            use Countable;

            #[Attribute(Attribute::TARGET_CLASS), Other]
            final readonly class Ledger extends Base implements Countable, \IteratorAggregate
            {
                use Macroable, Tappable { tap as protected; }

                public const string NAME = 'ledger', SHORT = 'l';
                final protected const LIMIT = PHP_INT_MAX - 1;
                private const SECRET = 1;
                public static ?self $instance = null;
                public private(set) int $count = 0;
                var $legacy;
                public string $label { get => strtoupper($this->label); set { $this->label = $value; } }

                public function __construct(
                    #[\SensitiveParameter] public readonly string $name,
                    protected (Countable&\Traversable)|null $entries = null,
                    int &...$tags,
                ) {}

                abstract protected static function make(array $items = ['a' => [1, 2]]): static;
                function list(): array { return match (true) { default => [] }; }
            }
            PHP);
        Assert::same(1, count($found));
        Assert::same('Acme\\Ledger', $found[0]->namespace);
        $ledger = $found[0]->item;
        Assert::same(true, $ledger instanceof ClassLike);
        Assert::same(['#[Attribute(Attribute::TARGET_CLASS)]', '#[Other]'], $ledger->declared->attributes);
        Assert::same([true, true], [$ledger->modifiers->final, $ledger->modifiers->readonly]);
        Assert::same([['Base'], ['Countable', '\\IteratorAggregate'], ['Macroable', 'Tappable']], [$ledger->extends, $ledger->implements, $ledger->traits]);
        $summary = array_map(static fn (Method|Property|ClassConstant|EnumCase $member): string => match (true) {
            $member instanceof ClassConstant => "const {$member->writtenType} {$member->declared->name} = {$member->value}",
            $member instanceof Property => sprintf('property %s %s %s %s %s', $member->modifiers->visibility?->value, $member->writtenType, $member->declared->name, $member->default, json_encode($member->hooks)),
            $member instanceof Method => sprintf('method %s %d %s', $member->declared->name, count($member->callable->parameters), $member->callable->returns),
            default => "case {$member->declared->name}",
        }, $ledger->members);
        Assert::same([
            "const string NAME = 'ledger'",
            "const string SHORT = 'l'",
            'const  LIMIT = PHP_INT_MAX - 1',
            'const  SECRET = 1',
            'property public ?self instance null null',
            'property public int count 0 null',
            'property public  legacy  null',
            'property public string label  ["get","set"]',
            'method __construct 3 ',
            // Its promoted parameters, each a property too.
            'property public string name  null',
            'property protected (Countable&\\Traversable)|null entries  null',
            'method make 1 static',
            'method list 0 array',
        ], $summary);
        Assert::same(Visibility::Private, $ledger->members[5]->modifiers->set);
        $parameters = $ledger->members[8]->callable->parameters;
        Assert::same(['#[\\SensitiveParameter]'], $parameters[0]->attributes);
        Assert::same(true, $parameters[0]->promotion?->readonly);
        Assert::same('(Countable&\\Traversable)|null', $parameters[1]->writtenType);
        Assert::same([true, true, null], [$parameters[2]->byReference, $parameters[2]->variadic, $parameters[2]->promotion]);
        $make = $ledger->members[11];
        Assert::same([true, true, "['a' => [1, 2]]"], [$make->modifiers->abstract, $make->modifiers->static, $make->callable->parameters[0]->default]);
    }

    public function testEnumsInterfacesAndBracedNamespacesAreRead(): void
    {
        $found = self::read("<?php\nnamespace Acme { enum Kind: string implements HasLabel { case Credit = 'credit'; case Debit = 'debit'; const DEFAULT = self::Credit; public function label(): string { return ''; } } }\nnamespace { interface Store extends \\Countable, Acme\\HasLabel { public function get(string \$key): mixed; } const VERSION = '1.0'; }\n");
        $kind = $found[0]->item;
        Assert::same([ClassKind::Enum, 'string'], [$kind->kind, $kind->backing]);
        Assert::same(true, $kind->members[0] instanceof EnumCase && $kind->members[0]->value === "'credit'");
        Assert::same(['', ['\\Countable', 'Acme\\HasLabel']], [$found[1]->namespace, $found[1]->item->extends]);
        Assert::same(true, $found[2]->item instanceof NamespaceConstant && $found[2]->item->value === "'1.0'");
    }

    public function testAnUnclosedClassIsAnErrorNamingItsLine(): void
    {
        Assert::throws(ParseException::class, 'line 3: the body of A is never closed', fn () => self::read("<?php\nclass A {\n    public function f() {}\n"));
    }

    public function testSourceThatIsntUtf8IsReadWithEachBadSequenceReplaced(): void
    {
        Assert::same("a\u{FFFD}b\u{FFFD}\u{FFFD}c\u{FFFD}", \GitHubNext\Projections\PhpApi\Unicode::lossy("a\xE9b\xE2\x82\xFFc\xF0\x9F\x98"));
    }

    public function testMembersDeclaredTogetherHaveModifiersOfTheirOwn(): void
    {
        $class = self::read('<?php class C { public const A = 1, B = 2; public int $x, $y; public function __construct(public int $p) {} }')[0]->item;
        [$a, $b, $x, $y, $constructor, $p] = $class->members;
        // A stage that hides one leaves the others as they were declared.
        $a->modifiers->visibility = Visibility::Private;
        $x->modifiers->visibility = Visibility::Private;
        $p->modifiers->visibility = Visibility::Private;
        Assert::same([Visibility::Public, Visibility::Public], [$b->modifiers->visibility, $y->modifiers->visibility]);
        Assert::same(Visibility::Public, $constructor->callable->parameters[0]->promotion->visibility);
    }
}
