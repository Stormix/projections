<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Domains\Database;
use GitHubNext\Projections\Extractor\Domains\Database\ColumnData;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Schema\Confidence;
use GitHubNext\Projections\Extractor\Schema\Entity;
use GitHubNext\Projections\Extractor\Schema\Extraction;
use GitHubNext\Projections\Extractor\Schema\LabelFormat;
use GitHubNext\Projections\Extractor\Schema\Presence;

/** The generated protocol and domain types: written as the protocol's JSON, and read back leniently. */
final class TypesTest
{
    public function testAWholeNumberPastWhatAnIntHoldsIsntOne(): void
    {
        Assert::same(PHP_INT_MIN, Json::int(Json::decode('-9223372036854775808')));
        Assert::same(null, Json::int(Json::decode('9223372036854775808')));
        Assert::same(9007199254740992, Json::int(9007199254740992.0));
    }

    public function testAnEntityWritesItsFieldsThatAreSetAndAnEmptyObjectAsOne(): void
    {
        $entity = new Entity(id: 'a', kind: 'k', label: 'A', labelFormat: LabelFormat::Text, data: [], confidence: Confidence::Derived);
        Assert::same('{"id":"a","kind":"k","label":"A","labelFormat":"text","data":{},"confidence":"derived"}', Json::encode($entity));
    }

    public function testAnExtractionHasTheProtocolsVersionAndTheDefaultSchemaUnlessItNamesOne(): void
    {
        Assert::json('{"protocolVersion":0,"schema":"graph/v0","entities":[],"relationships":[]}', new Extraction());
        Assert::json(
            '{"protocolVersion":0,"schema":"dag/v0","entities":[],"relationships":[],"presence":"absent"}',
            new Extraction(schema: 'dag/v0', presence: Presence::Absent),
        );
    }

    public function testReadingIgnoresWhatItDoesntKnowAndWhatIsntItsType(): void
    {
        $entity = Entity::fromJson(Json::decode('{"id":"a","kind":3,"label":"A","colour":"red","confidence":"unsure","evidence":[{"kind":"file","source":"a.php","location":{"line":2.0}}]}'));
        Assert::json('{"id":"a","kind":"","label":"A","evidence":[{"kind":"file","source":"a.php","location":{"line":2}}]}', $entity);
    }

    public function testADomainsFactoryMakesAnItemOfItsKindWithItsData(): void
    {
        $column = Database::column('column:users.id', 'id', new ColumnData(type: 'integer', primaryKey: true, additionalProperties: ['comment' => 'key']));
        Assert::json(
            '{"id":"column:users.id","kind":"column","label":"id","data":{"type":"integer","primaryKey":true,"comment":"key"}}',
            $column,
        );
        Assert::json('{"type":"text","comment":"kept"}', ColumnData::fromJson(Json::decode('{"type":"text","comment":"kept"}')));
    }
}
