<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Tests;

use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Extractor\Tests\Assert;
use GitHubNext\Projections\PhpApi\Api;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\Doc;
use GitHubNext\Projections\PhpApi\Options;
use GitHubNext\Projections\PhpApi\PublicApi;

require_once __DIR__ . '/Requests.php';

/**
 * The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's convention composed on top of
 * the built-in's default composition, through the public library alone, without changing the built-in. Its stage is the
 * example the README's "Extending" section shows.
 */
final class ExtendTest
{
    private const array FILES = [
        'composer.json' => '{"name": "acme/queue", "autoload": {"psr-4": {"Acme\\\\Queue\\\\": "src/"}}}',
        'src/Client.php' => <<<'PHP'
            <?php
            namespace Acme\Queue;

            use Acme\Queue\Attributes\Experimental;

            final class Client
            {
                public function __construct(public string $queue, #[Experimental] public readonly int $retries = 3) {}

                public function send(string $message): void {}

                #[Experimental]
                public function sendBatch(array $messages): void {}
            }

            #[Experimental]
            final class PriorityClient
            {
                public function send(string $message, int $priority): void {}
            }

            PHP,
        'src/Attributes/Experimental.php' => "<?php\nnamespace Acme\\Queue\\Attributes;\n\n#[\\Attribute]\nfinal class Experimental {}\n",
    ];

    /** Whether a declaration carries the team's `#[Experimental]` attribute, however it's written. */
    private static function experimental(Declared $declared): bool
    {
        foreach ($declared->attributes as $attribute) {
            if (str_starts_with(ltrim(substr($attribute, strlen('#[')), '\\'), 'Experimental')) {
                return true;
            }
        }

        return false;
    }

    /** The team's convention: API marked experimental isn't part of its compatibility promise, so it stays out of review. */
    private static function stableOnly(): Stage
    {
        return new Stage('stable-only', static fn (Api $api) => $api->retain(static fn (Declared $declared): bool => !self::experimental($declared)));
    }

    private static function extract(Pipeline $pipeline): \stdClass
    {
        return Requests::extract(Requests::package(self::FILES), [], static fn (): Pipeline => $pipeline)[0];
    }

    public function testATeamsConventionComposesOnTheBuiltIn(): void
    {
        $builtIn = self::extract(PublicApi::defaults(new Options()));
        $hidden = [
            'php:Acme\\Queue\\Client::sendBatch()',
            // A promoted property is a declaration of its own; the constructor keeps its parameter.
            'php:Acme\\Queue\\Client::$retries',
            'php:Acme\\Queue\\PriorityClient',
            'php:Acme\\Queue\\PriorityClient::send()',
        ];
        foreach ($hidden as $id) {
            Assert::same(true, in_array($id, Requests::ids($builtIn), true), "the built-in shows {$id}");
        }
        $extended = self::extract(PublicApi::defaults(new Options())->after(PublicApi::STAGE_PARSE, self::stableOnly()));
        $shown = Requests::ids($extended);
        foreach ($hidden as $id) {
            Assert::same(false, in_array($id, $shown, true), "{$id} is hidden");
        }
        foreach ($extended->relationships as $relationship) {
            Assert::same([true, true], [in_array($relationship->from, $shown, true), in_array($relationship->to, $shown, true)], $relationship->id);
        }
        // Everything else is the built-in's, as it draws it.
        $kept = array_values(array_filter($builtIn->entities, static fn (object $entity): bool => !in_array($entity->id, $hidden, true)));
        Assert::same(json_encode($kept), json_encode($extended->entities));
        Assert::same(json_encode($builtIn->metadata), json_encode($extended->metadata));
    }

    public function testACompositionNamingAMissingStageFailsNamingItsStages(): void
    {
        $error = Assert::throws(\InvalidArgumentException::class, '…', fn () => PublicApi::defaults(new Options())->after('lex', self::stableOnly()));
        $stages = 'php-public-api/manifest, php-public-api/parse, php-public-api/declarations';
        Assert::same(true, str_contains($error->getMessage(), 'lex') && str_contains($error->getMessage(), $stages), $error->getMessage());
    }

    /** A doc comment keeps every tag's name, so a team's own tags (`@experimental`) are a convention's to read. */
    public function testADocCommentKeepsEveryTagsName(): void
    {
        $doc = Doc::read("/**\n * Sends a batch.\n * @experimental\n * @deprecated Use send().\n */");
        Assert::same(['experimental', 'deprecated'], $doc->tags);
        Assert::same('Use send().', $doc->deprecated);
    }
}
