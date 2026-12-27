<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * How many tokens a language model is expected to count in a text: the estimate, the range a real count is expected to
 * fall in, and the estimator version and family that made it.
 */
final readonly class TokenEstimate implements \JsonSerializable
{
    public function __construct(
        public int $estimate,
        public int $low,
        public int $high,
        public string $estimator,
        public string $family,
    ) {}

    /** The estimate as JSON writes it: `estimate`, `low`, `high`, `estimator` and `family`, in that order. */
    public function jsonSerialize(): object
    {
        return Json::set([
            'estimate' => $this->estimate,
            'low' => $this->low,
            'high' => $this->high,
            'estimator' => $this->estimator,
            'family' => $this->family,
        ]);
    }
}
