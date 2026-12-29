<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\ExactNumber;
use GitHubNext\Projections\Extractor\Schema\Entity;
use GitHubNext\Projections\Extractor\Schema\Extraction;
use GitHubNext\Projections\Extractor\Testing\Fixtures;
use GitHubNext\Projections\Extractor\Testing\Preservation;
use GitHubNext\Projections\Extractor\Testing\WellFormed;
use GitHubNext\Projections\Extractor\Json;

/** The testing harness, on what an extractor's function returns. */
final class TestingTest
{
    public function testPreservationTakesWhatAnExtractorReturnsItsItemsKeyedOrTyped(): void
    {
        $composed = Preservation::compose(
            static fn (): array => ['entities' => ['service:api' => ['kind' => 'service', 'label' => 'api', 'data' => []]]],
            static fn (): Extraction => new Extraction(entities: [
                new Entity(id: 'service:db', kind: 'service', label: 'db'),
                new Entity(id: 'service:api', kind: 'service', label: 'api', data: []),
            ]),
        );
        Assert::same(['service:db'], $composed->added);
    }

    public function testAnExtensionThatKeepsABuiltInsExactNumbersPreservesThem(): void
    {
        $extraction = static fn (): array => [
            'entities' => [['id' => 'a', 'kind' => 'k', 'label' => 'A', 'data' => ['max' => PHP_INT_MAX, 'wide' => ExactNumber::integer('18446744073709551615')]]],
            'metadata' => ['limit' => 9007199254740992, 'ceiling' => 1.0e308, 'held' => ExactNumber::parse('1e+400')],
        ];
        Assert::same([], Preservation::compose($extraction, $extraction)->added);
    }

    public function testWellFormedRefusesWhatTheEngineRefuses(): void
    {
        $document = static fn (string $entity): \stdClass => Json::decode('{"protocolVersion":0,"schema":"graph/v0","entities":[' . $entity . '],"relationships":[]}');
        WellFormed::check($document('{"id":"a","kind":"k","label":"a()","labelParts":[{"text":"a","format":"code"},{"text":"()","format":"text"}]}'));
        Assert::throws(\InvalidArgumentException::class, 'Extraction is not well formed: /entities/0/id must be a nonblank string', static fn () => WellFormed::check($document("{\"id\":\"\u{00A0}\",\"kind\":\"k\",\"label\":\"A\"}")));
        Assert::throws(\InvalidArgumentException::class, 'Extraction is not well formed: /entities/0/labelParts must be runs of text, each with its format, that join exactly to its label', static fn () => WellFormed::check($document('{"id":"a","kind":"k","label":"b","labelParts":[{"text":"a","format":"code"}]}')));
    }

    public function testAFixtureIsADirectory(): void
    {
        Assert::throws(\InvalidArgumentException::class, 'No fixture directory ' . __FILE__, static fn () => Fixtures::request(__FILE__));
    }
}
