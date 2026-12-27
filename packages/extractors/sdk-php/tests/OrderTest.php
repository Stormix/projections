<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\CanonicalJson;
use GitHubNext\Projections\Extractor\Order;
use GitHubNext\Projections\Extractor\Text;

/** The orders and texts the SDK writes: IDs in UTF-16 code units, canonical JSON, and well-formed, bounded text. */
final class OrderTest
{
    public function testIdsSortInUtf16CodeUnits(): void
    {
        $ids = ["\u{FF5E}", "\u{E000}", "\u{1F600}", "\u{D7FF}", 'a'];
        usort($ids, Order::utf16(...));
        Assert::same(['a', "\u{D7FF}", "\u{1F600}", "\u{E000}", "\u{FF5E}"], $ids);
    }

    public function testCanonicalJsonWritesNumbersAndKeysAsJavaScriptDoes(): void
    {
        Assert::same('[1e+21,100000000000000000000,1e-7,0.000001,0.30000000000000004,-5,0]', CanonicalJson::encode([1e21, 1e20, 1e-7, 1e-6, 0.1 + 0.2, -5, -0.0]));
        Assert::same("{\"a\":[],\"b\":{\"\u{1F600}\":true,\"\u{FF5E}\":null}}", CanonicalJson::encode(['b' => ["\u{FF5E}" => null, "\u{1F600}" => true], 'a' => []]));
        Assert::same('{"presence":"present"}', CanonicalJson::encode(['presence' => \GitHubNext\Projections\Extractor\Schema\Presence::Present]));
        Assert::throws(\InvalidArgumentException::class, 'JSON numbers are finite, not NaN', static fn () => CanonicalJson::encode(['n' => NAN]));
    }

    public function testTextIsWellFormedAndCutBetweenCharacters(): void
    {
        Assert::same("a\u{FFFD}b", Text::wellFormed("a\xFFb"));
        Assert::same('a', Text::cut("a\u{1F600}", 3));
        Assert::same('Reading the widgets', Text::oneLine("Reading\n  the\t widgets "));
        Assert::same(null, Text::oneLine(" \n\u{3000}"));
    }
}
