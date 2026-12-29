<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Testing;

use GitHubNext\Projections\Extractor\Contract;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Request;

/**
 * Requests for an extractor's tests: what the runner would send it for a fixture directory, so a test runs the
 * extractor's function without a runner (`Extractor::runWith`, or the function itself).
 */
final class Fixtures
{
    private function __construct() {}

    /**
     * A request for the revision in `root`, a fixture directory: its files those under `root` (walked, so a fixture
     * needs no Git repository), the definition's `inputs` as given, and trusted or not.
     *
     * @param array<string, mixed>|object $inputs
     */
    public static function request(string $root, array|object $inputs = [], bool $trusted = false, string $id = 'fixture'): Request
    {
        $absolute = realpath($root);
        if ($absolute === false || !is_dir($absolute)) {
            throw new \InvalidArgumentException("No fixture directory {$root}");
        }
        $definition = ['id' => $id, 'extractor' => ['command' => ['php']], 'renderer' => 'graph', 'inputs' => Json::asObject($inputs)];

        return Request::read(Json::encode([
            'protocolVersion' => Contract::PROTOCOL_VERSION,
            'projection' => ['id' => $id, 'definition' => $definition],
            'repository' => [
                'mode' => 'materialized',
                'root' => $absolute,
                'checkout' => $absolute,
                'revision' => ['kind' => 'working-tree', 'ref' => 'HEAD', 'commit' => str_repeat('0', 40), 'dirty' => true],
            ],
            'capabilities' => ['trusted' => $trusted, 'network' => false],
        ]));
    }
}
