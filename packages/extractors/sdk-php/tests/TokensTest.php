<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Tokens;

/** Token estimates, held to the reference estimator by the shared cases. */
final class TokensTest
{
    public function testEstimatesMatchTheSharedCases(): void
    {
        $fixture = Json::decode((string) file_get_contents(__DIR__ . '/../../../schemas/fixtures/token-estimates.json'));
        foreach ($fixture->cases as $case) {
            $family = $case->family ?? null;
            if (isset($case->error)) {
                Assert::throws(\InvalidArgumentException::class, $case->error, static fn () => Tokens::estimate($case->text, $case->estimator, $family));
                continue;
            }
            Assert::json(Json::encode($case->expected), Tokens::estimate($case->text, $case->estimator, $family), $case->id);
            if (isset($case->pieces)) {
                Assert::json(Json::encode($case->pieces), Tokens::pieces($case->text, $case->estimator), "{$case->id} pieces");
            }
        }
    }

    public function testEmptyTextIsNoTokens(): void
    {
        Assert::same('{"estimate":0,"low":0,"high":0,"estimator":"1","family":"o200k"}', Json::encode(Tokens::estimate('', '1', 'o200k')));
        Assert::same(['1'], array_slice(Tokens::estimators(), 0, 1));
    }
}
