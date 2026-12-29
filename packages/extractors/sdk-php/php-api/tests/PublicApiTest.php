<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Tests\Assert;

require_once __DIR__ . '/Requests.php';

/** The built-in's composition over the `ledgerkit` package's two releases and the cases around them. */
final class PublicApiTest
{
    private static function ledgerkit(string $revision): \stdClass
    {
        return Requests::extract(Requests::fixtures("ledgerkit/{$revision}"))[0];
    }

    private static function signature(\stdClass $extraction, string $id): string
    {
        return Requests::entity($extraction, $id)->data->signature;
    }

    public function testTheAutoloadedPublicDeclarationsAreReadAndInternalPrivateAndTestOnesAreNot(): void
    {
        $extraction = self::ledgerkit('v1');
        Assert::same('present', $extraction->presence);
        Assert::same('acme/ledgerkit', $extraction->metadata->package);
        Assert::same(['src'], $extraction->metadata->sources);
        $ids = Requests::ids($extraction);
        foreach ([
            'php:Acme\\Ledger\\', 'php:Acme\\Ledger\\Formats\\', 'php:Acme\\Ledger\\Ledger', 'php:Acme\\Ledger\\Ledger::post()',
            'php:Acme\\Ledger\\Ledger::$entries', 'php:Acme\\Ledger\\Ledger::ROUNDING', 'php:Acme\\Ledger\\Concerns\\HasMemo::$memo',
            'php:Acme\\Ledger\\open_ledger()', 'php:const Acme\\Ledger\\VERSION', 'php:ledger()',
        ] as $id) {
            Assert::same(true, in_array($id, $ids, true), $id);
        }
        // Private members, @internal declarations, autoload-dev's tests and a final class's protected members aren't API.
        foreach ([
            'php:Acme\\Ledger\\Ledger::checksum()', 'php:Acme\\Ledger\\Ledger::SALT', 'php:Acme\\Ledger\\Ledger::rows()',
            'php:Acme\\Ledger\\Internal\\Checksum', 'php:Acme\\Ledger\\Internal\\', 'php:Acme\\Ledger\\Tests\\LedgerTest',
            'php:Acme\\Ledger\\Entry::cents()', 'php:Acme\\Ledger\\Formats\\CsvWriter::$separator',
        ] as $id) {
            Assert::same(false, in_array($id, $ids, true), $id);
        }
        Assert::same('Acme\\Ledger\\Entry::$amount', Requests::entity($extraction, 'php:Acme\\Ledger\\Entry::$amount')->label);
        Assert::same('Acme\\Ledger', Requests::entity($extraction, 'php:Acme\\Ledger\\')->label);
        Assert::same('ledger()', Requests::entity($extraction, 'php:ledger()')->label);
        Assert::json('{"kind":"source","source":"src/Ledger.php","location":{"line":17}}', Requests::entity($extraction, 'php:Acme\\Ledger\\Ledger')->evidence[0]);
        $contains = array_filter($extraction->relationships, static fn (object $relationship): bool => $relationship->from === 'php:Acme\\Ledger\\Ledger' && $relationship->to === 'php:Acme\\Ledger\\Ledger::post()');
        Assert::same(1, count($contains));
        Assert::same([], array_values(array_filter($extraction->relationships, static fn (object $relationship): bool => $relationship->to === 'php:ledger()')));
    }

    public function testSignaturesWriteEveryKindOfDeclaration(): void
    {
        $v1 = self::ledgerkit('v1');
        $v2 = self::ledgerkit('v2');
        foreach ([
            [$v1, 'php:Acme\\Ledger\\Ledger', "class Ledger implements Countable, IteratorAggregate\n    use HasMemo;"],
            [$v1, 'php:Acme\\Ledger\\Entry', 'final readonly class Entry'],
            [$v1, 'php:Acme\\Ledger\\Kind', 'enum Kind: string implements HasLabel'],
            [$v1, 'php:Acme\\Ledger\\Kind::Credit', "case Credit = 'credit'"],
            [$v1, 'php:Acme\\Ledger\\Kind::DEFAULT', 'public const DEFAULT = self::Credit'],
            [$v1, 'php:Acme\\Ledger\\Store', 'interface Store extends \\Countable'],
            [$v1, 'php:Acme\\Ledger\\Store::load()', 'public function load(string $name): ?Ledger'],
            [$v1, 'php:Acme\\Ledger\\Concerns\\HasMemo', 'trait HasMemo'],
            [$v1, 'php:Acme\\Ledger\\Concerns\\HasMemo::count()', 'abstract public function count(): int'],
            [$v1, 'php:Acme\\Ledger\\Formats\\Writer', 'abstract class Writer'],
            [$v1, 'php:Acme\\Ledger\\Formats\\Writer::write()', 'abstract public function write(Ledger $ledger, $stream): int'],
            [$v1, 'php:Acme\\Ledger\\Ledger::open()', 'public static function open(string $name, Kind ...$kinds): static'],
            [$v1, 'php:Acme\\Ledger\\Ledger::totals()', 'public function &totals(array &$into = []): array'],
            [$v1, 'php:Acme\\Ledger\\Ledger::$default', 'public static ?self $default = null'],
            [$v1, 'php:Acme\\Ledger\\Ledger::$name', 'public readonly string $name'],
            [$v1, 'php:Acme\\Ledger\\Ledger::$kind', 'protected Kind $kind'],
            [$v1, 'php:Acme\\Ledger\\Ledger::__construct()', 'public function __construct(public readonly string $name, protected Kind $kind = Kind::Credit)'],
            [$v1, 'php:Acme\\Ledger\\Entry::$amount', 'public int $amount'],
            [$v1, 'php:Acme\\Ledger\\Ledger::ROUNDING', 'final protected const ROUNDING = PHP_ROUND_HALF_UP'],
            [$v2, 'php:Acme\\Ledger\\Ledger::ROUNDING', 'final protected const int ROUNDING = PHP_ROUND_HALF_UP'],
            [$v2, 'php:Acme\\Ledger\\Ledger::$version', 'public private(set) int $version = 1'],
            [$v2, 'php:Acme\\Ledger\\Ledger::balance()', 'protected function balance(?Kind $kind = null, (Countable&Traversable)|null $only = null): int'],
            [$v1, 'php:const Acme\\Ledger\\VERSION', "const VERSION = '1.0'"],
            [$v1, 'php:Acme\\Ledger\\open_ledger()', 'function open_ledger(string $name): Ledger'],
            [$v1, 'php:ledger()', 'function ledger(): Ledger'],
            [$v2, 'php:Acme\\Ledger\\Formats\\JsonWriter::__construct()', 'public function __construct(public int $flags = JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR)'],
        ] as [$extraction, $id, $expected]) {
            Assert::same($expected, self::signature($extraction, $id), $id);
        }
    }

    public function testContractsRecordTheFactsCompatibilityRulesRead(): void
    {
        $v2 = self::ledgerkit('v2');
        $open = Requests::entity($v2, 'php:Acme\\Ledger\\Ledger::open()')->data;
        Assert::same(true, $open->contract->static);
        Assert::same(["#[\\Deprecated('Open ledgers with the helper function instead', since: '2.0')]"], $open->contract->attributes);
        // Why it is deprecated, in words: the attribute's message, or the doc comment's `@deprecated` text.
        Assert::same('Open ledgers with the helper function instead', $open->deprecated);
        Assert::json('{"name":"kinds","type":{"text":"Kind"},"optional":true,"variadic":true,"passing":"value"}', $open->contract->signatures[0]->parameters[1]);
        Assert::same('Use a new Entry with the note instead.', Requests::entity($v2, 'php:Acme\\Ledger\\Entry::withNote()')->data->deprecated);
        $totals = Requests::entity($v2, 'php:Acme\\Ledger\\Ledger::totals()')->data->contract->signatures[0]->parameters[0];
        Assert::same(['ref', '[]'], [$totals->passing, $totals->default]);
        $entry = Requests::entity($v2, 'php:Acme\\Ledger\\Entry')->data->contract;
        Assert::same([true, true], [$entry->sealed, $entry->native->readonly]);
        $amount = Requests::entity($v2, 'php:Acme\\Ledger\\Entry::$amount')->data->contract;
        Assert::same(true, $amount->readonly);
        Assert::json('{"read":"public"}', $amount->access);
        Assert::same(true, $amount->native->promoted);
        Assert::json('{"read":"public"}', Requests::entity($v2, 'php:Acme\\Ledger\\Ledger::$version')->data->contract->access);
        $kind = Requests::entity($v2, 'php:Acme\\Ledger\\Kind')->data->contract;
        Assert::same(['string', true], [$kind->underlying, $kind->sealed]);
        Assert::json('[{"relation":"implements","type":"HasLabel"}]', $kind->supertypes);
        Assert::same(true, Requests::entity($v2, 'php:Acme\\Ledger\\Store::load()')->data->contract->abstract);
        Assert::json('{"api":true,"traits":["HasMemo"]}', Requests::entity($v2, 'php:Acme\\Ledger\\Ledger')->data->contract->native);
        $constructor = Requests::entity($v2, 'php:Acme\\Ledger\\Ledger::__construct()')->data->contract;
        Assert::same(['constructor', 'void'], [$constructor->declaration, $constructor->signatures[0]->returns->text]);
    }

    /** A value is written whole however long, so a change anywhere in it shows. */
    public function testLongValuesAreWrittenWhole(): void
    {
        $id = 'php:Acme\\Ledger\\Ledger::CURRENCIES';
        $v2 = self::ledgerkit('v2');
        $value = Requests::entity($v2, $id)->data->contract->value;
        Assert::same(true, strlen($value) > 100, $value);
        Assert::same(true, str_ends_with($value, "'CHF' => 'Swiss franc']"), $value);
        Assert::same("public const CURRENCIES = {$value}", self::signature($v2, $id));
    }

    /** The breaking changes between the releases show as changed or removed declarations, the compatible ones as additions. */
    public function testAReleaseShowsItsBreakingAndCompatibleChanges(): void
    {
        [$v1, $v2] = [self::ledgerkit('v1'), self::ledgerkit('v2')];
        Assert::same('public function post(Entry $entry): void', self::signature($v1, 'php:Acme\\Ledger\\Ledger::post()'));
        Assert::same('public function post(Entry $entry, bool $strict): void', self::signature($v2, 'php:Acme\\Ledger\\Ledger::post()'));
        Assert::same('public function find(int|string $id): ?Entry', self::signature($v2, 'php:Acme\\Ledger\\Ledger::find()'));
        Assert::same([true, false], [in_array('php:Acme\\Ledger\\Ledger::merge()', Requests::ids($v1), true), in_array('php:Acme\\Ledger\\Ledger::merge()', Requests::ids($v2), true)]);
        Assert::same(false, in_array('php:Acme\\Ledger\\Store::delete()', Requests::ids($v1), true));
        Assert::same('function open_ledger(string $name, Kind $kind = Kind::Credit): Ledger', self::signature($v2, 'php:Acme\\Ledger\\open_ledger()'));
        foreach (['php:Acme\\Ledger\\Ledger::reverse()', 'php:Acme\\Ledger\\Kind::Transfer', 'php:Acme\\Ledger\\Formats\\JsonWriter', 'php:Acme\\Ledger\\Entry::$memo'] as $added) {
            Assert::same([false, true], [in_array($added, Requests::ids($v1), true), in_array($added, Requests::ids($v2), true)], $added);
        }
        // A final class's protected method is no one else's to call.
        Assert::same(false, in_array('php:Acme\\Ledger\\Formats\\JsonWriter::header()', Requests::ids($v2), true));
    }

    public function testNamespacesScopeTheApi(): void
    {
        [$extraction] = Requests::extract(Requests::fixtures('ledgerkit/v1'), ['namespaces' => ['Acme\\Ledger\\Formats']]);
        $ids = Requests::ids($extraction);
        Assert::same(true, in_array('php:Acme\\Ledger\\Formats\\Writer', $ids, true));
        Assert::same([], array_values(array_filter($ids, static fn (string $id): bool => !str_contains($id, 'Formats'))));
        Assert::same(
            "inputs.namespaces doesn't name PHP namespaces: set it to the namespaces to show, such as Acme\\Ledger. First: inputs.namespaces names PHP namespaces such as `Acme\\Ledger`, not \"Acme Ledger\"",
            Requests::failure(Requests::fixtures('ledgerkit/v1'), ['namespaces' => ['Acme Ledger']]),
        );
    }

    public function testAnUnreadableFileIsReportedUnresolvedAndTheRestIsRead(): void
    {
        [$extraction, $request] = Requests::extract(Requests::fixtures('broken'));
        $ids = Requests::ids($extraction);
        Assert::same(true, in_array('php:Broken\\Good::ok()', $ids, true));
        Assert::same([], array_values(array_filter($ids, static fn (string $id): bool => str_contains($id, 'Bad'))));
        Assert::json('[{"source":"src/Bad.php","line":9,"reason":"a string is never closed"}]', $extraction->metadata->unresolved);
        Assert::same(["src/Bad.php:9: src/Bad.php can't be read, so its declarations are left out: a string is never closed"], array_map('strval', $request->warnings()));
    }

    public function testARevisionWithoutComposerJsonHasAnAbsentApi(): void
    {
        [$extraction] = Requests::extract(Requests::fixtures('ledgerkit/v1/src'));
        Assert::same('absent', $extraction->presence);
        Assert::same([], $extraction->entities);
    }

    public function testAPackageInASubdirectoryIsReadWithItsRoot(): void
    {
        [$extraction] = Requests::extract(Requests::fixtures(), ['root' => 'ledgerkit/v2']);
        Assert::same('ledgerkit/v2/src/Ledger.php', Requests::entity($extraction, 'php:Acme\\Ledger\\Ledger')->evidence[0]->source);
    }

    public function testConstantsPromotionsEncodingsAndSwitchesKeepTheirDeclarations(): void
    {
        $root = Requests::package([
            'composer.json' => '{"autoload": {"classmap": ["src/"]}}',
            'src/Acme.php' => "<?php\nnamespace Acme;\n\nconst Status = 1;\nclass Status {}\n\nfinal class Money\n{\n    private function __construct(public readonly int \$cents, protected int \$scale = 2) {}\n}\n\nswitch (PHP_OS_FAMILY) {\n    case 'Windows':\n    default:\n        function helper(): void {}\n        break;\n}\n",
            // A Latin-1 comment isn't UTF-8.
            'src/Legacy.php' => "<?php\n// Caf\xe9\nfunction legacy(): void {}\n",
        ]);
        [$extraction, $request] = Requests::extract($root);
        $ids = Requests::ids($extraction);
        foreach (['php:const Acme\\Status', 'php:Acme\\Status', 'php:Acme\\Money::$cents', 'php:Acme\\helper()', 'php:legacy()'] as $id) {
            Assert::same(true, in_array($id, $ids, true), $id);
        }
        Assert::same('Acme\\Status', Requests::entity($extraction, 'php:const Acme\\Status')->label);
        // The constructor is private, and the final class's protected property isn't API.
        Assert::same([false, false], [in_array('php:Acme\\Money::__construct()', $ids, true), in_array('php:Acme\\Money::$scale', $ids, true)]);
        Assert::same([], $request->warnings());
    }

    public function testAManifestThatIsntJsonFailsSayingWhereAsSerdeJsonDoes(): void
    {
        foreach ([
            "{\"name\": \"acme/kit\",\n" => 'composer.json:2: not valid JSON: EOF while parsing a value at line 2 column 0',
            '{"a": 1,}' => 'composer.json:1: not valid JSON: trailing comma at line 1 column 9',
            "{\"a\" 1}" => 'composer.json:1: not valid JSON: expected `:` at line 1 column 6',
            '{"a": 1e999}' => 'composer.json:1: not valid JSON: number out of range at line 1 column 11',
            '["acme/kit"]' => 'composer.json: not a JSON object',
        ] as $manifest => $first) {
            $failure = Requests::failure(Requests::package(['composer.json' => $manifest]));
            Assert::same("The package's manifest doesn't parse as a JSON object: fix it. First: {$first}", $failure, $manifest);
        }
    }
}
