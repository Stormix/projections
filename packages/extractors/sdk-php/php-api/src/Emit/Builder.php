<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Emit;

use GitHubNext\Projections\PhpApi\ClassConstant;
use GitHubNext\Projections\PhpApi\ClassKind;
use GitHubNext\Projections\PhpApi\ClassLike;
use GitHubNext\Projections\PhpApi\Declaration;
use GitHubNext\Projections\PhpApi\Declared;
use GitHubNext\Projections\PhpApi\EnumCase;
use GitHubNext\Projections\PhpApi\FunctionDeclaration;
use GitHubNext\Projections\PhpApi\Method;
use GitHubNext\Projections\PhpApi\NamespaceConstant;
use GitHubNext\Projections\PhpApi\Property;
use GitHubNext\Projections\PhpApi\Visibility;

/**
 * The `api/v0` entities and relationships of a package's declarations: a namespace for each namespace with public
 * declarations, containing its classes, interfaces, traits, enums, functions and constants, each class containing its
 * public members, and its protected ones when it can be extended.
 *
 * @internal
 */
final class Builder
{
    /** The prefix of every ID. */
    public const string ID_PREFIX = 'php:';

    /**
     * What follows `ID_PREFIX` in a namespace constant's ID (`php:const Acme\VERSION`), so it never shares one with a
     * class of the same name.
     */
    public const string CONSTANT_ID_PREFIX = 'const ';

    /** How a nested declaration's signature indents its second line (a class's `use` of traits). */
    private const string INDENT = '    ';

    /** The constructor's name. */
    private const string CONSTRUCTOR = '__construct';

    /** @var array<string, array<string, mixed>> The entities, by ID. */
    private array $entities = [];

    /** @var array<string, array<string, mixed>> The relationships, by ID. */
    private array $relationships = [];

    /** @var list<array{string, int, string}> Declarations declared again under an ID already taken: path, line, ID. */
    public array $duplicates = [];

    /** A declaration's fully qualified name: its namespace and its name. */
    private static function qualified(string $namespace, string $name): string
    {
        return $namespace === '' ? $name : "{$namespace}\\{$name}";
    }

    /**
     * Whether `namespace` is one of `selected` (or inside one); every namespace is when none is selected.
     *
     * @param list<string> $selected
     */
    public static function selected(string $namespace, array $selected): bool
    {
        if ($selected === []) {
            return true;
        }
        foreach ($selected as $chosen) {
            $chosen = trim($chosen, '\\');
            if ($namespace === $chosen || str_starts_with($namespace, "{$chosen}\\")) {
                return true;
            }
        }

        return false;
    }

    /**
     * Adds the entity `id`, labeled as PHP spells it (its ID without the prefix: `Acme\Ledger\Ledger::post()`), and its
     * `contains` relationship from `container`; false, adding nothing, when the ID is already taken.
     *
     * @param array<string, mixed> $data
     */
    private function add(string $id, string $kind, array $data, string $path, int $line, ?string $container): bool
    {
        $label = str_starts_with($id, self::ID_PREFIX) ? substr($id, strlen(self::ID_PREFIX)) : $id;

        return $this->addLabeled($id, $label, $kind, $data, $path, $line, $container);
    }

    /**
     * Adds the entity `id` labeled `label`, and its `contains` relationship from `container`; false, adding nothing, when
     * the ID is already taken.
     *
     * @param array<string, mixed> $data
     */
    private function addLabeled(string $id, string $label, string $kind, array $data, string $path, int $line, ?string $container): bool
    {
        if (isset($this->entities[$id])) {
            $this->duplicates[] = [$path, $line, $id];
            return false;
        }
        $this->entities[$id] = [
            'id' => $id,
            'kind' => $kind,
            'label' => $label,
            'data' => $data,
            'confidence' => 'authoritative',
            'evidence' => [['kind' => 'source', 'source' => $path, 'location' => ['line' => $line]]],
        ];
        if ($container !== null) {
            $relationship = "contains:{$container}->{$id}";
            $this->relationships[$relationship] = [
                'id' => $relationship,
                'kind' => 'contains',
                'from' => $container,
                'to' => $id,
                'confidence' => 'authoritative',
            ];
        }

        return true;
    }

    /**
     * The data of a declaration: its signature, its contract and, when it is deprecated, why (`deprecated`), which the api
     * renderer draws as words.
     *
     * @param array<string, mixed> $contract
     *
     * @return array<string, mixed>
     */
    private static function data(string $signature, array $contract, Declared $declared): array
    {
        $data = ['signature' => $signature, 'contract' => $contract];
        $reason = Writer::deprecation($declared);
        if ($reason !== null) {
            $data['deprecated'] = $reason;
        }

        return $data;
    }

    /**
     * The namespace entity a declaration in `namespace` is contained by, added the first time: `php:` and the namespace
     * with a trailing `\` (`php:Acme\Ledger\`), so it never shares an ID with a class of the same name and sorts just
     * before what it holds. The global namespace has none.
     */
    private function namespace(string $namespace, string $path, int $line): ?string
    {
        if ($namespace === '') {
            return null;
        }
        $id = self::ID_PREFIX . $namespace . '\\';
        $this->entities[$id] ??= [
            'id' => $id,
            'kind' => 'module',
            'label' => $namespace,
            'confidence' => 'authoritative',
            'data' => [
                'signature' => "namespace {$namespace}",
                'contract' => ['declaration' => 'module', 'term' => 'namespace', 'visibility' => 'public'],
            ],
            'evidence' => [['kind' => 'source', 'source' => $path, 'location' => ['line' => $line]]],
        ];

        return $id;
    }

    /**
     * Adds one file's public declarations.
     *
     * @param list<Declaration> $declarations
     * @param list<string> $namespaces
     */
    public function declarations(string $path, array $declarations, array $namespaces): void
    {
        foreach ($declarations as $declaration) {
            if (!self::selected($declaration->namespace, $namespaces)) {
                continue;
            }
            $declared = $declaration->declared();
            if ($declared->doc->internal) {
                continue;
            }
            $container = $this->namespace($declaration->namespace, $path, $declared->line);
            $name = self::qualified($declaration->namespace, $declared->name);
            $item = $declaration->item;
            if ($item instanceof ClassLike) {
                $this->class($item, $name, $container, $path);
            } elseif ($item instanceof FunctionDeclaration) {
                $this->function($item, $name, $container, $path);
            } else {
                $this->constant($item, $name, $container, $path);
            }
        }
    }

    private function function(FunctionDeclaration $function, string $name, ?string $container, string $path): void
    {
        $declared = $function->declared;
        $callable = $function->callable;
        $reference = $callable->byReference ? '&' : '';
        $signature = "function {$reference}{$declared->name}" . Writer::callable($callable);
        $contract = Writer::contract('function', 'function', Visibility::Public, $declared);
        $contract['signatures'] = [Writer::signature($callable, false)];
        $this->add(self::ID_PREFIX . "{$name}()", 'function', self::data($signature, $contract, $declared), $path, $declared->line, $container);
    }

    private function constant(NamespaceConstant $constant, string $name, ?string $container, string $path): void
    {
        $declared = $constant->declared;
        $signature = "const {$declared->name} = {$constant->value}";
        $contract = Writer::contract('constant', 'constant', Visibility::Public, $declared);
        $contract['readonly'] = true;
        $contract['value'] = $constant->value;
        // A namespace constant may share its name with a class (`const Status = 1; class Status {}`).
        $id = self::ID_PREFIX . self::CONSTANT_ID_PREFIX . $name;
        $this->addLabeled($id, $name, 'constant', self::data($signature, $contract, $declared), $path, $declared->line, $container);
    }

    private function class(ClassLike $class, string $name, ?string $container, string $path): void
    {
        $declared = $class->declared;
        $header = [];
        if ($class->modifiers->final) {
            $header[] = 'final';
        }
        if ($class->modifiers->abstract) {
            $header[] = 'abstract';
        }
        if ($class->modifiers->readonly) {
            $header[] = 'readonly';
        }
        $header[] = $class->kind->keyword();
        $signature = implode(' ', $header) . ' ' . $declared->name;
        if ($class->backing !== null) {
            $signature .= ": {$class->backing}";
        }
        if ($class->extends !== []) {
            $signature .= ' extends ' . implode(', ', $class->extends);
        }
        if ($class->implements !== []) {
            $signature .= ' implements ' . implode(', ', $class->implements);
        }
        if ($class->traits !== []) {
            $signature .= "\n" . self::INDENT . 'use ' . implode(', ', $class->traits) . ';';
        }
        [$kind, $declaration] = match ($class->kind) {
            ClassKind::Class_, ClassKind::Trait => ['class', 'class'],
            ClassKind::Interface => ['interface', 'interface'],
            ClassKind::Enum => ['enum', 'enum'],
        };
        $contract = Writer::contract($declaration, $class->kind->keyword(), Visibility::Public, $declared);
        if ($class->modifiers->abstract) {
            $contract['abstract'] = true;
        }
        // Nothing extends a final class or an enum.
        $sealed = $class->modifiers->final || $class->kind === ClassKind::Enum;
        if ($sealed) {
            $contract['sealed'] = true;
        }
        if ($class->backing !== null) {
            $contract['underlying'] = $class->backing;
        }
        $supertypes = [];
        foreach ($class->extends as $base) {
            $supertypes[] = ['relation' => 'extends', 'type' => $base];
        }
        foreach ($class->implements as $interface) {
            $supertypes[] = ['relation' => 'implements', 'type' => $interface];
        }
        if ($supertypes !== []) {
            $contract['supertypes'] = $supertypes;
        }
        if ($class->traits !== []) {
            Writer::native($contract, 'traits', $class->traits);
        }
        if ($class->modifiers->readonly) {
            Writer::native($contract, 'readonly', true);
        }
        $id = self::ID_PREFIX . $name;
        if (!$this->add($id, $kind, self::data($signature, $contract, $declared), $path, $declared->line, $container)) {
            return;
        }
        foreach ($class->members as $member) {
            match (true) {
                $member instanceof Method => $this->method($class, $member, $id, $path, $sealed),
                $member instanceof Property => $this->property($class, $member, $id, $path, $sealed),
                $member instanceof ClassConstant => $this->classConstant($class, $member, $id, $path, $sealed),
                $member instanceof EnumCase => $this->case($member, $id, $path),
            };
        }
    }

    /**
     * Whether a member with `visibility` and `declared` is API: public, or protected in a class that can be extended, and
     * not `@internal`. A final class's protected members can't be reached from outside it.
     */
    private static function reachable(Visibility $visibility, Declared $declared, bool $sealed): bool
    {
        return !$declared->doc->internal && match ($visibility) {
            Visibility::Public => true,
            Visibility::Protected => !$sealed,
            Visibility::Private => false,
        };
    }

    private function method(ClassLike $class, Method $method, string $classId, string $path, bool $sealed): void
    {
        $interface = $class->kind === ClassKind::Interface;
        $declared = $method->declared;
        if (!self::reachable($method->modifiers->visibility(), $declared, $sealed)) {
            return;
        }
        $callable = $method->callable;
        $constructor = strlen($declared->name) === strlen(self::CONSTRUCTOR) && strcasecmp($declared->name, self::CONSTRUCTOR) === 0;
        $reference = $callable->byReference ? '&' : '';
        $signature = Writer::modifiers($method->modifiers, $interface) . " function {$reference}{$declared->name}" . Writer::callable($callable);
        $contract = Writer::contract($constructor ? 'constructor' : 'method', 'method', $method->modifiers->visibility(), $declared);
        if ($method->modifiers->static) {
            $contract['static'] = true;
        }
        if ($method->modifiers->abstract || $interface) {
            $contract['abstract'] = true;
        }
        if ($method->modifiers->final) {
            $contract['sealed'] = true;
        }
        $contract['signatures'] = [Writer::signature($callable, $constructor)];
        $this->add("{$classId}::{$declared->name}()", 'method', self::data($signature, $contract, $declared), $path, $declared->line, $classId);
    }

    private function classConstant(ClassLike $class, ClassConstant $constant, string $classId, string $path, bool $sealed): void
    {
        $interface = $class->kind === ClassKind::Interface;
        $declared = $constant->declared;
        if (!self::reachable($constant->modifiers->visibility(), $declared, $sealed)) {
            return;
        }
        $writtenType = $constant->writtenType === null ? '' : "{$constant->writtenType} ";
        $signature = Writer::modifiers($constant->modifiers, $interface) . " const {$writtenType}{$declared->name} = {$constant->value}";
        $contract = Writer::contract('constant', 'class constant', $constant->modifiers->visibility(), $declared);
        $contract['readonly'] = true;
        if ($constant->modifiers->final) {
            $contract['sealed'] = true;
        }
        if ($constant->writtenType !== null) {
            $contract['type'] = ['text' => $constant->writtenType];
        }
        $contract['value'] = $constant->value;
        $this->add("{$classId}::{$declared->name}", 'constant', self::data($signature, $contract, $declared), $path, $declared->line, $classId);
    }

    private function case(EnumCase $case, string $classId, string $path): void
    {
        $declared = $case->declared;
        if ($declared->doc->internal) {
            return;
        }
        $signature = $case->value === null ? "case {$declared->name}" : "case {$declared->name} = {$case->value}";
        $contract = Writer::contract('variant', 'case', Visibility::Public, $declared);
        $contract['readonly'] = true;
        if ($case->value !== null) {
            $contract['value'] = $case->value;
        }
        $this->add("{$classId}::{$declared->name}", 'member', self::data($signature, $contract, $declared), $path, $declared->line, $classId);
    }

    private function property(ClassLike $class, Property $property, string $classId, string $path, bool $sealed): void
    {
        $declared = $property->declared;
        $visibility = $property->modifiers->visibility();
        if (!self::reachable($visibility, $declared, $sealed)) {
            return;
        }
        $modifiers = clone $property->modifiers;
        // A readonly class's properties are all readonly.
        $readonly = $modifiers->readonly || $class->modifiers->readonly;
        $modifiers->readonly = $modifiers->readonly && !$class->modifiers->readonly;
        $interface = $class->kind === ClassKind::Interface;
        $signature = Writer::modifiers($modifiers, $interface);
        if ($property->writtenType !== null) {
            $signature .= " {$property->writtenType}";
        }
        $signature .= " \${$declared->name}";
        if ($property->default !== null) {
            $signature .= " = {$property->default}";
        }
        if ($property->hooks !== null) {
            $signature .= ' { ' . implode(' ', array_map(static fn (string $hook): string => "{$hook};", $property->hooks)) . ' }';
        }
        $contract = Writer::contract('property', 'property', $visibility, $declared);
        if ($property->writtenType !== null) {
            $contract['type'] = ['text' => $property->writtenType];
        }
        if ($modifiers->static) {
            $contract['static'] = true;
        }
        if ($readonly) {
            $contract['readonly'] = true;
        }
        if ($modifiers->abstract || $interface) {
            $contract['abstract'] = true;
        }
        if ($modifiers->final) {
            $contract['sealed'] = true;
        }
        $contract['access'] = Writer::access($visibility, $modifiers->set, $readonly, $property->hooks);
        if ($property->promoted) {
            Writer::native($contract, 'promoted', true);
        }
        $this->add("{$classId}::\${$declared->name}", 'property', self::data($signature, $contract, $declared), $path, $declared->line, $classId);
    }

    /**
     * The entities and relationships, each in ID order.
     *
     * @return array{list<array<string, mixed>>, list<array<string, mixed>>}
     */
    public function build(): array
    {
        ksort($this->entities, SORT_STRING);
        ksort($this->relationships, SORT_STRING);

        return [array_values($this->entities), array_values($this->relationships)];
    }
}
