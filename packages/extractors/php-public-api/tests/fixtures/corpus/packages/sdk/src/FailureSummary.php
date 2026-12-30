<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A failure report's summary of an error the extractor didn't throw with `Extractor::fail`, in the SDK's words alone
 * (.decisions/0034-failure-summaries-are-the-sdks-words.md), or with `Summaries::Messages` its messages, a tool still
 * said in the SDK's words.
 *
 * @internal
 */
final class FailureSummary
{
    /** How many errors deep a summary follows an error's previous ones. */
    public const int MAX_CAUSES = 16;

    /** The longest class name a summary says. */
    private const int MAX_TYPE_CHARS = 128;

    /** The most characters a summary keeps, as the Rust SDK's: a reason is one line someone reads. */
    private const int MAX_SUMMARY_CHARS = 1000;

    /** The marks besides white space that may separate a message's own words from its previous error's message. */
    private const string SEPARATORS = ':;,-';

    private function __construct() {}

    /**
     * A failure's summary for `error`: which stages failed, outermost first, then which tool and how, else that the
     * extractor failed, with the error's class. Never a message: one could repeat what a tool was given or wrote, or a
     * secret. With `Summaries::Messages`, the messages instead, a tool still said in the SDK's words. Either way, a
     * failed tool's purpose, the author's words, leads it, once.
     */
    public static function of(\Throwable $error, Summaries $summaries): string
    {
        [$summary, $tool] = self::unpurposed($error, $summaries);
        if ($tool === null || $tool->purpose === null) {
            return $summary;
        }

        return self::summarized("{$tool->purpose} failed: {$summary}");
    }

    /**
     * The summary without its tool's purpose, and the failed tool it names, if any.
     *
     * @return array{string, ToolException|null}
     */
    private static function unpurposed(\Throwable $error, Summaries $summaries): array
    {
        $messages = $summaries === Summaries::Messages;
        // A failed tool's whole message, which ends with what it wrote: no other message may share it.
        $toolMessage = $messages ? self::wholeToolMessageIn($error) : '';
        $stages = [];
        $said = [];
        $type = null;
        $seen = [];
        for ($at = $error, $depth = 0; $at !== null && $depth < self::MAX_CAUSES; $at = $at->getPrevious(), $depth++) {
            if (isset($seen[spl_object_id($at)])) {
                break;
            }
            $seen[spl_object_id($at)] = true;
            if ($at instanceof ToolException) {
                $words = $messages ? $said : $stages;
                $words[] = $at->summaryWords();

                return [self::summarized(implode(': ', $words)), $at];
            } elseif ($at instanceof StageFailedException) {
                $words = StageFailedException::words($at->stage);
                if (!in_array($words, $stages, true)) {
                    $stages[] = $words;
                    $said[] = $words;
                }
            } else {
                $type ??= self::typeOf($at);
                $own = $messages ? self::own($at, $toolMessage) : '';
                if ($own !== '' && !in_array($own, $said, true)) {
                    $said[] = $own;
                }
            }
        }
        if ($messages) {
            $shared = implode(': ', $said);

            return [$shared === '' ? Messages::EXTRACTOR_FAILED : self::summarized($shared), null];
        }
        $failed = $stages === [] ? Messages::EXTRACTOR_FAILED : array_pop($stages);
        $stages[] = $type === null ? $failed : "{$failed} with {$type}";

        return [self::summarized(implode(': ', $stages)), null];
    }

    /** The class `error` is (`RuntimeException`, `App\Schema\ReadException`), as a summary may say it: a name, never text. */
    private static function typeOf(\Throwable $error): ?string
    {
        $name = get_class($error);
        $short = substr($name, (int) strrpos('\\' . $name, '\\'));
        foreach ([$name, $short] as $candidate) {
            if (strlen($candidate) <= self::MAX_TYPE_CHARS && preg_match('/^[A-Za-z_][A-Za-z0-9_\\\\]*$/', $candidate) === 1) {
                return $candidate;
            }
        }

        return null;
    }

    /** What `error`'s message says of its own: without its previous error's message, or a failed tool's whole one. */
    private static function own(\Throwable $error, string $toolMessage): string
    {
        $previous = $error->getPrevious();
        $message = self::ownWords(trim($error->getMessage()), $previous === null ? '' : trim($previous->getMessage()));

        return self::without($message, $toolMessage);
    }

    /**
     * `message` without `said`, its previous error's message, when it ends with it whole, after nothing or a separator
     * (white space, `:`, `;`, `,` or `-`): the chain says it next. What's left loses its trailing separators. Words that
     * only end as the previous message does are the author's own.
     */
    private static function ownWords(string $message, string $said): string
    {
        if ($said === '' || !str_ends_with($message, $said)) {
            return $message;
        }
        $before = substr($message, 0, -strlen($said));
        if ($before !== '' && !self::separator(self::lastCharacter($before))) {
            return $message;
        }

        return self::trimSeparators($before, '');
    }

    /**
     * `message` without `whole`, a failed tool's whole message: cut back to where it starts, at the message's start or
     * after `: ` or `(`, wherever it does, then without trailing separators. A message that quotes only part of what the
     * tool wrote is the author's own text.
     */
    private static function without(string $message, string $whole): string
    {
        if ($whole === '') {
            return $message;
        }
        for ($at = strpos($message, $whole); $at !== false; $at = strpos($message, $whole, $at + 1)) {
            $before = substr($message, 0, $at);
            if ($before === '' || str_ends_with($before, ': ') || str_ends_with($before, '(')) {
                return self::trimSeparators($before, '(');
            }
        }

        return $message;
    }

    /** The whole message of the first `ToolException` among `error` and its previous ones, trimmed; empty when none. */
    private static function wholeToolMessageIn(\Throwable $error): string
    {
        for ($at = $error, $depth = 0; $at !== null && $depth < self::MAX_CAUSES; $at = $at->getPrevious(), $depth++) {
            if ($at instanceof ToolException) {
                return trim($at->getMessage());
            }
        }

        return '';
    }

    /** `text` without the separators, white space and `also` it ends with. */
    private static function trimSeparators(string $text, string $also): string
    {
        while ($text !== '') {
            $last = self::lastCharacter($text);
            if (!self::separator($last) && !str_contains($also, $last)) {
                break;
            }
            $text = substr($text, 0, -strlen($last));
        }

        return $text;
    }

    /** Whether `character` may separate a message's own words from what it repeats. */
    private static function separator(string $character): bool
    {
        return Text::isWhiteSpace($character) || ($character !== '' && str_contains(self::SEPARATORS, $character));
    }

    /** The last UTF-8 character of `text`, or its last byte when that ends no character. */
    private static function lastCharacter(string $text): string
    {
        return preg_match('/.$/su', $text, $match) === 1 ? $match[0] : substr($text, -1);
    }

    /** `text` as a summary says it: well formed, and bounded. */
    public static function summarized(string $text): string
    {
        return self::bounded(Text::wellFormed($text));
    }

    /**
     * `text` when it has at most `MAX_SUMMARY_CHARS` characters, else at most that many of them followed by an
     * ellipsis. A cut inside a word keeps none of that word: a URL cut before its `@host` would keep credentials no
     * redaction can recognize.
     */
    private static function bounded(string $text): string
    {
        $characters = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        if (count($characters) <= self::MAX_SUMMARY_CHARS) {
            return $text;
        }
        $end = self::MAX_SUMMARY_CHARS;
        while ($end > 0 && !Text::isWhiteSpace($characters[$end])) {
            $end--;
        }

        return preg_replace('/[' . Text::WHITE_SPACE . ']+$/u', '', implode('', array_slice($characters, 0, $end))) . "\u{2026}";
    }
}
