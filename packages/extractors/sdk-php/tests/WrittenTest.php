<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Written;

/** A declaration's written form, as every SDK builds it. */
final class WrittenTest
{
    private const string PARAMETERS = '/signatures/0/parameters';

    public function testAWrittenFormsSignatureIsItsFragmentsTextAndAStructuresTextIsItsFragments(): void
    {
        $first = self::PARAMETERS . '/0';
        $second = self::PARAMETERS . '/1';
        $written = (new Written())
            ->push('void ', '/signatures/0/returns', 'type')
            ->push('f', null, 'name')
            ->push('(', self::PARAMETERS)
            ->push('String', "{$first}/type", 'type')
            ->push(' ', $first)
            ->push('a', $first, 'parameter')
            ->push(', ', self::PARAMETERS, 'separator')
            ->push('', $second)
            ->push('int', "{$second}/type", 'type')
            ->push(' ', $second)
            ->push('b', $second, 'parameter')
            ->push(')', self::PARAMETERS);
        Assert::same('void f(String a, int b)', $written->signature());
        $fragments = $written->fragments();
        Assert::same(11, count($fragments));
        Assert::same('{"text":"(","of":"/signatures/0/parameters"}', Json::encode($fragments[2]));
        Assert::same($written->signature(), Written::text($fragments));
        Assert::same('int b', Written::text($fragments, $second));
        Assert::same('(String a, int b)', Written::text($fragments, self::PARAMETERS));
        // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
        Assert::same('', Written::text($fragments, '/signatures/0/param'));
    }

    public function testAnEmptyWrittenFormHasNoFragments(): void
    {
        $written = (new Written())->push('');
        Assert::same([], $written->fragments());
        Assert::same('', $written->signature());
    }
}
