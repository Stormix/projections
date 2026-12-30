<?php

declare(strict_types=1);

// The corpus's macros composition (CorpusTest, the corpus's README), run as an extractor: the built-in's, its apply
// stage made with a macro for each way one expands or can't, as the Rust capture made it.

require __DIR__ . '/../../autoload.php';
require __DIR__ . '/../autoload.php';

use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Schema\LaravelSchema;
use GitHubNext\Projections\Laravel\Schema\Options;

$macro = static fn (string $php): Macro => new Macro(static fn (): string => $php);
// What the capture's `echoArgs` wrote of a call: its arguments, and Rust's `Debug` of two bindings.
$echoArgs = static function (MacroCall $call): string {
    $names = array_map(static fn (?string $name): string => $name ?? '-', $call->names);
    $literals = array_map(static fn (?Literal $literal): string => $literal === null ? '?' : $literal->display(), $call->literals);
    $argument = $call->argument(1, 'length');
    $position = $call->position(0, 'name');
    $debugArgument = $argument === null ? 'None' : 'Some(' . json_encode($argument, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . ')';
    $debugPosition = $position === null ? 'None' : "Some({$position})";

    return '$table->string(' . implode(', ', $call->arguments) . "); // {$call->name} " . implode(',', $names) . ' '
        . implode(',', $literals) . " {$debugArgument} {$debugPosition}";
};
$macros = (new Macros())
    ->define('auditColumns', $macro("\$table->foreignId('created_by')->nullable()->constrained('users');\n\$table->foreignId('updated_by')->nullable()->constrained('users');"))
    ->define('money', new Macro(static function (MacroCall $call): string {
        $name = $call->text(0, 'name') ?? throw new CannotExpandException("money takes the column's name");

        return "\$table->decimal('{$name}', 12, 2)->unsigned();";
    }))
    ->define('broken', new Macro(static fn (): string => throw new CannotExpandException('broken macro')))
    ->define('unparsable', $macro("\$table->string('x"))
    ->define('recursive', $macro('$table->recursive();'))
    ->define('echoArgs', new Macro($echoArgs))
    ->define('sized', new Macro(static function (MacroCall $call): string {
        $name = $call->text(0, 'name') ?? throw new CannotExpandException('sized needs a name');
        $precision = $call->text(1, 'precision') ?? '2';

        return "\$table->decimal('{$name}', 10, {$precision});";
    }))
    ->define('withIf', $macro("if (Schema::hasTable('invoices')) { \$table->string('if_yes'); } else { \$table->string('if_no'); }\nforeach (\$a as \$b) {}"))
    ->define('dropper', $macro('$table->drop();'))
    ->define('nested', $macro("\$table->money('nested_money');\n\$table->auditColumns();"))
    ->define('renamer', $macro("\$table->rename('renamed_by_macro_2');"))
    ->define('returner', $macro("return;\n\$table->string('after');"))
    ->define('looper', $macro("while (true) { \$table->string('w'); }"))
    ->define('assigner', $macro("\$n = 'assigned_col';\n\$table->string(\$n);\n\$table->engine = 'Macro';"));

LaravelSchema::run(static fn (Options $options) => LaravelSchema::defaults($options)->replace(LaravelSchema::STAGE_APPLY, LaravelSchema::applyStage($macros)));
