<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Reading the extractor request: bounded, JSON, an object, and one that speaks this protocol.
 *
 * @internal
 */
final class RequestReader
{
    private function __construct() {}

    /**
     * All of `stream`, failing past the most a request may hold.
     *
     * @param resource $stream
     *
     * @throws \InvalidArgumentException it holds more
     */
    public static function bounded($stream): string
    {
        $text = stream_get_contents($stream, Contract::MAX_REQUEST_BYTES + 1);
        if ($text === false) {
            throw new \RuntimeException('The extractor request on stdin could not be read');
        }
        if (strlen($text) > Contract::MAX_REQUEST_BYTES) {
            throw new \InvalidArgumentException(
                'The extractor request on stdin is over ' . Contract::MAX_REQUEST_BYTES . ' bytes, the most it holds',
            );
        }

        return $text;
    }

    /**
     * The request `text` holds, checked: JSON, an object, and of this protocol's version.
     *
     * @throws \InvalidArgumentException it isn't
     */
    public static function message(string $text): \stdClass
    {
        try {
            $value = Json::decode($text);
        } catch (\JsonException $error) {
            throw new \InvalidArgumentException(Words::say(Messages::REQUEST_NOT_JSON, ['error' => $error->getMessage()]), 0, $error);
        }
        if (!$value instanceof \stdClass) {
            throw new \InvalidArgumentException(Messages::REQUEST_NOT_OBJECT);
        }
        if (!property_exists($value, 'protocolVersion')) {
            throw new \InvalidArgumentException(Words::say(Messages::REQUEST_NO_PROTOCOL_VERSION, [
                'protocolVersion' => Contract::PROTOCOL_VERSION,
            ]));
        }
        $version = $value->protocolVersion;
        // 0.0 is this protocol's too.
        if ((!is_int($version) && !is_float($version)) || $version != Contract::PROTOCOL_VERSION) {
            throw new \InvalidArgumentException(Words::say(Messages::REQUEST_PROTOCOL_VERSION, [
                'version' => Words::quoted($version),
                'protocolVersion' => Contract::PROTOCOL_VERSION,
            ]));
        }

        return $value;
    }
}
