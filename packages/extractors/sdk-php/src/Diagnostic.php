<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A message about the examined revision, located where known: a warning (`Request::warn`), or the first error a
 * failure found (`Extractor::fail`). `path` is relative to the project; `line` and `column` count from 1; `code` is
 * the tool's own code for it (`CS0103`).
 */
final readonly class Diagnostic implements \JsonSerializable
{
    public function __construct(
        /** What it says: a nonempty string. */
        public string $message,
        /** The file it is about, relative to the project. */
        public ?string $path = null,
        /** The line it is about, from 1. */
        public ?int $line = null,
        /** The column it is about, from 1. */
        public ?int $column = null,
        /** The tool's own code for it. */
        public ?string $code = null,
    ) {}

    /**
     * `given` checked, as `label` (`A warning`) names it in what it says is wrong: a `Diagnostic`, a message alone, or
     * a decoded JSON object or an array with a `message` and, where known, its `path`, `line`, `column` and `code`.
     *
     * @throws \InvalidArgumentException it isn't one: it has no message, or a field of another type
     */
    public static function from(mixed $given, string $label): self
    {
        if ($given instanceof self) {
            return self::from($given->jsonSerialize(), $label);
        } elseif (is_string($given)) {
            return self::from(['message' => $given], $label);
        } elseif (!$given instanceof \stdClass && !(is_array($given) && ($given === [] || !array_is_list($given)))) {
            throw new \InvalidArgumentException(Words::say(Messages::DIAGNOSTIC_NOT_OBJECT, [
                'label' => $label,
                'kind' => Words::described($given),
            ]));
        }
        $fields = Json::fields($given);
        $message = $fields['message'] ?? null;
        if (!is_string($message) || Text::blank($message)) {
            throw new \InvalidArgumentException(Words::say(Messages::DIAGNOSTIC_NEEDS_MESSAGE, [
                'label' => $label,
                'message' => Words::quoted($message),
            ]));
        }
        foreach (['path', 'code'] as $name) {
            if (isset($fields[$name]) && !is_string($fields[$name])) {
                throw new \InvalidArgumentException(Words::say(Messages::DIAGNOSTIC_FIELD_NOT_STRING, [
                    'label' => $label,
                    'field' => $name,
                    'value' => Words::quoted($fields[$name]),
                ]));
            }
        }
        foreach (['line', 'column'] as $name) {
            if (isset($fields[$name]) && (!is_int($fields[$name]) || $fields[$name] < 1)) {
                throw new \InvalidArgumentException(Words::say(Messages::DIAGNOSTIC_FIELD_NOT_POSITIVE, [
                    'label' => $label,
                    'field' => $name,
                    'value' => Words::quoted($fields[$name]),
                ]));
            }
        }

        return new self($message, $fields['path'] ?? null, $fields['line'] ?? null, $fields['column'] ?? null, $fields['code'] ?? null);
    }

    /** `src/app.php:12:3 E1: message`: where it is, its code and its message, as much of them as it has. */
    public function __toString(): string
    {
        $location = null;
        if ($this->path !== null) {
            $location = $this->path;
            if ($this->line !== null) {
                $location .= ':' . $this->line;
                if ($this->column !== null) {
                    $location .= ':' . $this->column;
                }
            }
        }
        if ($location !== null && $this->code !== null) {
            return "{$location} {$this->code}: {$this->message}";
        } elseif ($location !== null) {
            return "{$location}: {$this->message}";
        } elseif ($this->code !== null) {
            return "{$this->code}: {$this->message}";
        } else {
            return $this->message;
        }
    }

    /** As the protocol writes it: its fields that are set. */
    public function jsonSerialize(): object
    {
        return Json::set([
            'message' => $this->message,
            'path' => $this->path,
            'line' => $this->line,
            'column' => $this->column,
            'code' => $this->code,
        ]);
    }
}
