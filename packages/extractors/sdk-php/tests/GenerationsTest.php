<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Basis;
use GitHubNext\Projections\Extractor\ExactNumber;
use GitHubNext\Projections\Extractor\Generations;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Request;

/** Generated values: a basis names what a value came from, and the store's value for it is reused. */
final class GenerationsTest
{
    public function testABasisHashesItsPartsButTheModelAndItsDigestIsTheOtherSdks(): void
    {
        $basis = Basis::of(['source' => 'abc', 'model' => 'gpt-x', 'prompt' => ['a' => 1]]);
        Assert::same('gpt-x', $basis['model']);
        Assert::same('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', $basis['source']);
        // As the Python SDK writes it.
        Assert::same('sha256:33500258dc9cd6be7606e7a7e30660897530cad2a9577e46c72ad66b0d1bc908', Basis::digest($basis));
        Assert::throws(\InvalidArgumentException::class, 'A basis has 1 to 16 parts, not 0', static fn () => Basis::of([]));
        Assert::throws(\InvalidArgumentException::class, 'Basis part "1x": a letter, then up to 63 letters, digits, _ or -', static fn () => Basis::of(['1x' => 'a']));
    }

    public function testTheStoresValueIsReusedAndADamagedLineSkipped(): void
    {
        $basis = Basis::of(['source' => 'abc']);
        $store = tempnam(sys_get_temp_dir(), 'generations');
        file_put_contents($store, Json::encode(['path' => '/entities/*/data/summary', 'basis' => Basis::digest($basis), 'value' => 'kept']) . "\n{damaged\n");
        try {
            $generations = Generations::read(Request::read(Json::encode([
                'protocolVersion' => 0,
                'projection' => ['id' => 'g', 'definition' => ['id' => 'g']],
                'repository' => ['mode' => 'in-place', 'root' => sys_get_temp_dir(), 'revision' => ['kind' => 'working-tree', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => true]],
                'capabilities' => ['trusted' => false, 'network' => false],
                'generations' => ['file' => $store],
            ])));
        } finally {
            unlink($store);
        }
        Assert::same(1, $generations->size());
        Assert::same('kept', $generations->generate('/entities/*/data/summary', $basis, static fn (): string => 'new'));
        Assert::same('new', $generations->generate('/entities/*/data/summary', Basis::of(['source' => 'abd']), static fn (): string => 'new'));
    }

    public function testAnExactNumberIsReadBackAsTheNumberPhpHoldsAndWrittenAsItsNumber(): void
    {
        Assert::same(PHP_INT_MIN, ExactNumber::parse('-9223372036854775808'));
        Assert::same(1.0e308, ExactNumber::parse('1e+308'));
        Assert::same('18446744073709551615', ExactNumber::parse('18446744073709551615')?->text);
        Assert::same('1e+400', ExactNumber::parse('1e+400')?->text);
        Assert::same('1e-400', ExactNumber::parse('1e-400')?->text);
        Assert::same('1.00000000000000000001e+20', ExactNumber::parse('1.00000000000000000001e+20')?->text);
        Assert::same(null, ExactNumber::parse('007'));
        Assert::same(null, ExactNumber::parse('1E+20'));
        Assert::same('-12', ExactNumber::integer('-0012')->text);
        Assert::same('1e+16', ExactNumber::textOf(1.0e16));
        Assert::same(null, ExactNumber::textOf(9007199254740991));
        $wide = ExactNumber::integer('340282366920938463463374607431768211455');
        // Json writes it as its number, and its tree keeps it, as Request::finish reads an extraction.
        Assert::same('[340282366920938463463374607431768211455,12]', Json::encode([$wide, ExactNumber::integer('12')]));
        $tree = Json::tree((object) ['wide' => $wide]);
        Assert::same(true, $tree->wide instanceof ExactNumber && $tree->wide->text === $wide->text);
        // A string is a string, even one a held number wrote.
        $literal = $wide->jsonSerialize();
        Assert::same('{"literal":"340282366920938463463374607431768211455"}', Json::encode(['literal' => $literal]));
        Assert::same($literal, Json::tree((object) ['literal' => $literal])->literal);
    }
}
