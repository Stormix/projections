<?php

declare(strict_types=1);

// The PHP SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case, `{"family", "case"}`, on
// stdin and writes `{"value"}` or `{"error"}` on stdout. Every case runs in this process through the SDK's public API,
// but a result case, whose extractor runs as a process of its own (`--result`) as the runner runs one. Not part of the
// package the SDK ships.

require __DIR__ . '/../autoload.php';

use GitHubNext\Projections\Extractor\Contract;
use GitHubNext\Projections\Extractor\ExactNumber;
use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Generations;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\Schema\Extraction;
use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Extractor\StageFailedException;
use GitHubNext\Projections\Extractor\Summaries;
use GitHubNext\Projections\Extractor\Testing\Preservation;
use GitHubNext\Projections\Extractor\Tokens;
use GitHubNext\Projections\Extractor\ToolException;
use GitHubNext\Projections\Extractor\ToolFailedException;

/** The environment variable that hands a result case to the extractor this driver runs as. */
const CASE_VARIABLE = 'PROJECTIONS_CONFORMANCE_CASE';

/** How many characters of what a failed tool wrote a failures case's `quote` keeps. */
const QUOTED_CHARACTERS = 60;

/**
 * A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
 * failure or extraction run, as an extractor written in PHP would.
 */
function protocol(stdClass $case): mixed
{
    $request = Request::read(property_exists($case, 'stdinText') ? $case->stdinText : Json::encode($case->stdin));
    if (isset($case->accessors)) {
        $values = new stdClass();
        foreach ($case->accessors as $name) {
            $values->{$name} = match ($name) {
                'project' => $request->project(),
                'repositoryRoot' => $request->repositoryRoot(),
                'root' => $request->root(),
                'checkout' => $request->checkout(),
                'cacheDirectory' => $request->cacheDirectory(),
                'id' => $request->id(),
                'definition' => $request->definition(),
                'inputs' => $request->inputs(),
                'trusted' => $request->trusted(),
            };
        }

        return $values;
    }
    $checked = [];
    foreach ($case->checks ?? [] as [$check, $argument]) {
        $checked[] = match ($check) {
            'subjectExists' => $request->subjectExists($argument),
            'subjectMatches' => $request->subjectMatches($argument),
        };
    }
    foreach ($case->warnings ?? [] as $warning) {
        $request->warn($warning);
    }
    if (isset($case->fail)) {
        return $request->failureReport(Extractor::fail(...$case->fail));
    }
    if (!isset($case->result)) {
        return $checked;
    }

    return Json::decode($request->encode($request->finish(native($request, $case->result))));
}

/**
 * A case's result with each `{"native": [type, text]}` in its free-form data the number a PHP extractor holds (an `int`,
 * a `float`, an `ExactNumber` for an integer past an `int`, or `json`, as `Json::decode` reads a document), each
 * `{"record": fields}` those fields (a record writes its fields as an object), each `{"replayed": [path, model]}` the
 * value the generation store holds for that path and a basis of that model alone, and each `{"input": name}` that input
 * as `Request::inputs` reads it.
 */
function native(Request $request, stdClass $result): stdClass
{
    $store = Generations::read($request);
    $walk = static function (mixed $value) use (&$walk, $request, $store): mixed {
        if (is_array($value)) {
            return array_map($walk, $value);
        } elseif (!$value instanceof stdClass) {
            return $value;
        }
        $fields = get_object_vars($value);
        $marker = count($fields) === 1 ? (string) array_key_first($fields) : null;
        $given = $marker === null ? null : $fields[$marker];
        if ($marker === 'native' && is_array($given)) {
            return nativeNumber(...$given);
        } elseif ($marker === 'record' && $given instanceof stdClass) {
            return $walk($given);
        } elseif ($marker === 'replayed' && is_array($given)) {
            [$path, $model] = $given;

            return $store->generate($path, ['model' => $model], static fn () => throw new RuntimeException("the generation store holds no value for {$path}"));
        } elseif ($marker === 'input' && is_string($given)) {
            return Json::fields($request->inputs())[$given] ?? null;
        }
        $walked = new stdClass();
        foreach ($fields as $name => $item) {
            $walked->{$name} = $walk($item);
        }

        return $walked;
    };
    $data = static function (mixed $item) use ($walk): mixed {
        if ($item instanceof stdClass && ($item->data ?? null) instanceof stdClass) {
            $item = clone $item;
            $data = new stdClass();
            foreach (get_object_vars($item->data) as $name => $value) {
                $data->{$name} = $walk($value);
            }
            $item->data = $data;
        }

        return $item;
    };
    $built = clone $result;
    foreach (['entities', 'relationships'] as $listed) {
        $items = $result->{$listed} ?? null;
        if (is_array($items)) {
            $built->{$listed} = array_map($data, $items);
        } elseif ($items instanceof stdClass) {
            $built->{$listed} = (object) array_map($data, get_object_vars($items));
        }
    }
    if (($result->metadata ?? null) instanceof stdClass) {
        $built->metadata = $data((object) ['data' => $result->metadata])->data;
    }

    return $built;
}

/** A case's native number: `type` (`int64`, `uint64`, `double`, `integer` or `json`) read from `text`. */
function nativeNumber(string $type, string $text): mixed
{
    return match ($type) {
        'int64' => (int) $text,
        // PHP's int is 64-bit and signed: an integer past it is an ExactNumber.
        'uint64', 'integer' => ExactNumber::parse($text) ?? throw new RuntimeException("not an integer: {$text}"),
        'double' => (float) $text,
        'json' => Json::decode($text),
        default => throw new RuntimeException("no native type {$type}"),
    };
}

/** A round-trip case: a request or an extraction read into the SDK's types and written again. */
function roundTrip(stdClass $case): mixed
{
    if ($case->message === 'request') {
        return Json::tree(Request::read(Json::encode($case->value))->message());
    }

    return Json::tree(Extraction::fromJson($case->value));
}

/** A contract case: the value the SDK uses for the constant the case names. */
function contract(stdClass $case): mixed
{
    $name = strtoupper(preg_replace('/([a-z0-9])([A-Z])/', '$1_$2', $case->name));
    if (!defined(Contract::class . "::{$name}")) {
        throw new RuntimeException("The SDK has no constant {$name}");
    }

    return constant(Contract::class . "::{$name}");
}

/**
 * A failures case: an extractor run as `Extractor::run` runs one, on the case's request, that warns and then fails as
 * the case says, or throws its error, each message the one around the next's. Its answer is the failure report it
 * wrote on stdout, its exit status and what it wrote to stderr.
 */
function failures(stdClass $case): mixed
{
    $stdin = fopen('php://memory', 'w+b');
    fwrite($stdin, Json::encode($case->stdin));
    rewind($stdin);
    $stdout = fopen('php://memory', 'w+b');
    $stderr = fopen('php://memory', 'w+b');
    $summaries = ($case->summaries ?? null) === 'messages' ? Summaries::Messages : Summaries::Sdk;
    $exit = Extractor::runWith(
        static function (Request $request) use ($case): never {
            foreach ($case->warnings ?? [] as $warning) {
                $request->warn($warning);
            }
            if (isset($case->fail)) {
                throw Extractor::fail(...$case->fail);
            }
            if (isset($case->tools)) {
                throw wrapped($request, $case);
            }
            $raised = null;
            foreach (array_reverse($case->raise) as $message) {
                $raised = new RuntimeException($message, 0, $raised);
            }
            throw $raised;
        },
        $stdin,
        $stdout,
        $stderr,
        $summaries,
    );
    rewind($stdout);
    rewind($stderr);

    return (object) ['exit' => $exit, 'report' => Json::decode(stream_get_contents($stdout)), 'stderr' => stream_get_contents($stderr)];
}

/** The error a failures case's tool ends with, run as an extractor runs one, for its purpose. */
function toolError(Request $request, stdClass $tool): ToolException
{
    // PHP runs no command line itself, nor an argument list through a shell: sh -c runs one.
    $command = isset($tool->command) ? $tool->command : ['sh', '-c', $tool->shell];
    try {
        $request->run($command[0], array_slice($command, 1), purpose: $tool->purpose ?? null, maxStdout: $tool->maxStdout ?? null);
    } catch (ToolException $failed) {
        return $failed;
    }
    throw new RuntimeException('the tool ' . Json::encode($tool) . ' succeeded');
}

/** A failures case's tools' error, through each of its `wrap` in turn. */
function wrapped(Request $request, stdClass $case): Throwable
{
    $errors = array_map(static fn (stdClass $tool): ToolException => toolError($request, $tool), $case->tools);
    $error = $errors[0];
    foreach ($case->wrap ?? [] as $wrap) {
        if (isset($wrap->aggregate)) {
            throw new RuntimeException('PHP has no error that holds several, which gaps.json declares');
        } elseif (isset($wrap->stage)) {
            $raised = $error;
            try {
                (new Pipeline(new Stage($wrap->stage, static function () use ($raised): never {
                    throw $raised;
                })))->run(null);
            } catch (StageFailedException $failed) {
                $error = $failed;
            }
        } else {
            $error = raisedAround($wrap, $error, $errors[0]);
        }
    }

    return $error;
}

/**
 * `error` as a `cause`, `same`, `dashed`, `repeat`, `quote` or `embed` wrap raises it; a quote is of what the first
 * tool, `tool`, wrote, wherever its error now is.
 */
function raisedAround(stdClass $wrap, Throwable $error, ToolException $tool): Throwable
{
    if (isset($wrap->cause)) {
        return new RuntimeException($wrap->cause, 0, $error);
    } elseif (isset($wrap->dashed)) {
        return new RuntimeException("{$wrap->dashed} - {$error->getMessage()}", 0, $error);
    } elseif (isset($wrap->same)) {
        return new RuntimeException($error->getMessage(), 0, $error);
    } elseif (isset($wrap->repeat)) {
        return new RuntimeException("{$wrap->repeat}: {$error->getMessage()}", 0, $error);
    } elseif (isset($wrap->quote)) {
        if (!$tool instanceof ToolFailedException) {
            throw new RuntimeException('a quoted tool didn\'t fail');
        }
        $quoted = implode('', array_slice(preg_split('//u', $tool->stderr, -1, PREG_SPLIT_NO_EMPTY), 0, QUOTED_CHARACTERS));

        return new RuntimeException("{$wrap->quote}: {$quoted}", 0, $error);
    } else {
        return new RuntimeException("{$wrap->embed} ({$error->getMessage()})", 0, $error);
    }
}

/** A tokens case: the estimate, and the pieces the pre-tokenizer splits the text into. */
function tokens(stdClass $case): mixed
{
    return (object) [
        'expected' => Tokens::estimate($case->text, $case->estimator, $case->family ?? null),
        'pieces' => Tokens::pieces($case->text, $case->estimator),
    ];
}

/** A composition case: its stages, each recording its name in the context (one named `fails` fails), composed. */
function composition(stdClass $case): mixed
{
    $stage = static fn (string $name): Stage => new Stage($name, static function (ArrayObject $ran) use ($name): void {
        if ($name === 'fails') {
            throw new RuntimeException('the stage `fails` ran');
        }
        $ran[] = $name;
    });
    $pipeline = new Pipeline(...array_map($stage, $case->stages));
    foreach ($case->operations as $operation) {
        [$verb, $name] = $operation;
        $pipeline = match ($verb) {
            'replace' => $pipeline->replace($name, $stage($operation[2])),
            'without' => $pipeline->without($name),
            default => $pipeline->{$verb}($name, ...array_map($stage, $operation[2])),
        };
    }
    if (!($case->run ?? false)) {
        return array_map(static fn (Stage $each): string => $each->name, $pipeline->stages);
    }
    $ran = new ArrayObject();
    $pipeline->run($ran);

    return $ran->getArrayCopy();
}

/** A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time). */
function preservation(stdClass $case): mixed
{
    $runs = 0;
    $composed = Preservation::compose(
        static fn (): stdClass => Json::tree($case->builtIn),
        static function () use ($case, &$runs): stdClass {
            $runs++;

            return Json::tree($runs > 1 && isset($case->again) ? $case->again : $case->extended);
        },
    );

    return (object) ['added' => $composed->added];
}

/** A well-formed case: the harness over one extraction, as the built-in's and the extension's alike. */
function wellFormed(stdClass $case): mixed
{
    $extraction = static fn (): stdClass => Json::tree($case->extraction);
    Preservation::compose($extraction, $extraction);

    return (object) ['wellFormed' => true];
}

/**
 * A result case: an extractor run as a process of its own, as `Extractor::run` runs one, on the case's request naming a
 * result file. Its answer is its exit status and what it wrote to stdout; the runner reads its result.
 */
function result(stdClass $case): mixed
{
    $environment = [...getenv(), CASE_VARIABLE => Json::encode($case)];
    $process = proc_open([PHP_BINARY, '-n', __FILE__, '--result'], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => STDERR], $pipes, null, $environment);
    fwrite($pipes[0], Json::encode($case->stdin));
    fclose($pipes[0]);
    $stdout = stream_get_contents($pipes[1]);
    fclose($pipes[1]);

    return (object) ['exit' => proc_close($process), 'stdout' => $stdout];
}

/** A result case's extractor, run as this process: it prints around publishing, runs its child, then fails or returns its extraction. */
function publishing(): never
{
    $case = Json::decode(getenv(CASE_VARIABLE));
    $exit = Extractor::runWith(
        static function (Request $request) use ($case): array {
            if (isset($case->print->before)) {
                echo $case->print->before, "\n";
            }
            if (isset($case->child)) {
                // Its stdout is the extractor's, as a child process's is.
                $child = proc_open($case->child->command, [1 => STDOUT, 2 => STDERR], $pipes);
                $status = proc_close($child);
                if ($status !== 0) {
                    throw new RuntimeException("the child exited with {$status}");
                }
            }
            if (isset($case->fail)) {
                throw Extractor::fail($case->fail);
            }

            return ['entities' => $case->entities ?? []];
        },
        STDIN,
        STDOUT,
        STDERR,
    );
    if (isset($case->print->after)) {
        echo $case->print->after, "\n";
    }
    exit($exit);
}

if (in_array('--result', $argv, true)) {
    publishing();
}

$given = Json::decode(stream_get_contents(STDIN));
$families = [
    'protocol' => protocol(...),
    'scope-globs' => protocol(...),
    'round-trip' => roundTrip(...),
    'contract' => contract(...),
    'failures' => failures(...),
    'result' => result(...),
    'tokens' => tokens(...),
    'composition' => composition(...),
    'preservation' => preservation(...),
    'well-formed' => wellFormed(...),
];
$run = $families[$given->family] ?? null;
if ($run === null) {
    $answer = ['error' => "this driver has no family {$given->family}"];
} else {
    try {
        $answer = ['value' => $run($given->case)];
    } catch (Throwable $error) {
        $answer = ['error' => $error->getMessage()];
    }
}
echo Json::encode($answer);
