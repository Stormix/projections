# Semantic contracts

- **`api/v0`:** assembly, exported type and public/protected member entities all
  have `data.signature` strings. Roslyn supplies overload-aware documentation
  IDs, parameter/default values, generic constraints, nullability, constants,
  visible property accessors and source attributes. Roslyn omits function
  pointer types from documentation IDs. Identity version 3 extends version 2's
  `|fp<position>:<type>` suffix to indexer parameters and to function pointers
  inside arrays, pointers, tuples and generic or containing types. Positions are
  zero-based, in parameter order. A conversion to such a type appends
  `|fpReturn:<type>` after any parameter suffixes. Each type is the URI-escaped
  full type, including wrappers and calling convention. For identity only,
  generic parameters use documentation-style ordinals, named and unnamed tuples
  expand to `System.ValueTuple` without labels, `dynamic` becomes
  `System.Object`, and `nint` and `nuint` become `System.IntPtr` and
  `System.UIntPtr`. Convention modifiers are sorted and repeated modifiers
  collapse unless that would turn an extensible convention into a built-in one.
  These normalizations can change even direct parameter IDs from version 2.
  Suffixes apply even to a lone overload and exclude parameter names. The
  compilation replays the build's compiler arguments: sources, references,
  defines, language version, nullable context, warning options,
  `.editorconfig`/`.globalconfig` severities and the project's source
  generators, so generated members are part of the API. As in the compiler, a
  generator resolves dependencies from its own directory or the build's other
  analyzer references (such as `Vogen.SharedTypes.dll` for Vogen).
  Namespace/type/member identity includes the assembly's simple name, not its
  version or file path. Nested private/internal types and private/internal
  members are excluded. Method bodies and private setters do not become
  signatures. Source paths and locations occur only in evidence/metadata and are
  ignored by semantic comparison; generated sources keep their
  generator-relative paths. Assembly renames change identity; type/member
  renames are additions/removals, not guessed correspondence. Only the selected
  project's assembly is exported, not every referenced assembly. Analyzers and
  diagnostic suppressors do not run, as before. MSBuild reports about 1 KB per
  compiler argument; through a results file that allows very large projects,
  while SDKs before 8.0.300 report on stdout, bounded to 8 MiB (roughly 5,000
  source files and references), and fail explicitly beyond it.
- **`architecture/v0`:** actual `ServiceDescriptor` values produce service,
  registration and implementation entities. Each descriptor retains its
  lifetime, keyed/unkeyed status and registration kind, and its order **within
  its service/key group** is the `ordinal` of the service's `registration` link
  to it. A registration is identified by its binding, not its place:
  `<service>:registration:<implementation type>`, or
  `…:registration:factory:<method>` for a factory, with `#2`, `#3` for the same
  binding registered again, so a registration inserted in the middle changes no
  other one's identity. A factory is named by its source, never by a name the
  compiler makes up: a named method by its type, name, type arguments and
  parameters, and an anonymous function (a lambda, an anonymous method or a
  local function) by the type and member whose body declares it, with the
  member's type arguments
  (`…:registration:factory:App:App.Setup::AddCore:lambda`, then `…:lambda#2` for
  the member's next one for the same service). The compiler numbers its closure
  classes and functions by their place (`<>c__DisplayClass18_0`,
  `<AddCore>b__19_0`), so those names shift whenever the registering code is
  recompiled, and an unchanged registration would read as removed and another
  added (identity version 3). The registration's `factory` is the factory as C#
  names it (`Setup.Create<Order>`, or `lambda in Setup.AddCore` and
  `lambda in Setup.AddCore #2`), without guessing its returned type or
  dependencies. Multiple registrations remain separate, reflecting both
  enumerable resolution order and last-registration selection. Changing a
  lifetime modifies, rather than replaces, the registration. Instance values are
  not serialized. Constructor dependencies become `dependsOn` relationships from
  an implementation to the services it injects, identified by the parameter's
  name and carrying `parameter`, `collection` and `optional` (not its position,
  so inserting or reordering parameters changes no other dependency). They are
  `derived`, not authoritative: the container's own selection rule is replayed,
  picking the greediest public constructor whose parameters are all registered
  or defaulted. `IEnumerable<T>` parameters resolve to `T`, closed generic
  parameters resolve to an open generic registration, and `[FromKeyedServices]`
  resolves to the keyed service. Factory, instance and open generic
  registrations contribute no dependency relationships, and any implementation
  with no viable constructor is listed in
  `metadata.unconstructableImplementations`. Keyed services require the
  application's Microsoft.Extensions.DependencyInjection 8 or newer; earlier
  versions report every registration as unkeyed. Supported stable keys are
  primitives, enums, Guid, Type and `KeyedService.AnyKey`, and records and
  structs that keep their default equality whose fields are all stable keys
  themselves, identified by those fields. That identity is part of the service's
  ID; its `key` is the key as C# writes it (`"paypal"`, `PaymentKind.Card`,
  `typeof(Gateway)`, `Route { Name = "orders" }`). A key compared by reference
  or by custom equality has no stable identity: its registration is skipped and
  listed in `metadata.unidentifiedKeyedRegistrations`. A service resolved
  manually through `IServiceProvider` will not appear as a constructor
  dependency; an offline pre-exported extraction can explicitly declare an
  implementation-to-service `resolves` relationship for a known runtime lookup.
  The dependency-injection renderer distinguishes that dashed runtime link from
  constructor injection. Compiler-generated factory method names can change when
  lambdas are reordered; prefer named factory methods when that stability
  matters.
- **`database/v0`:** EF's actual relational `IModel` supplies `table` entities,
  `column` entities with string `data.type` and `data.databaseType` (both EF's
  store type, such as `nvarchar(200)`), primary/unique keys, indexes and check
  constraints. Foreign keys become `relation` relationships with ordered
  local/principal columns and delete behavior. Columns include nullability,
  lengths, precision, defaults, computed expressions, collation and value
  generation. IDs use schema/table/column or database constraint names,
  independent of CLR source paths. Table splitting/owned types are read from the
  relational model rather than guessed from entity classes. Views, sequences and
  provider-specific annotations are currently not represented; this is a model
  projection, not a comparison with a running database. The application's EF
  Core 6 or newer with a relational provider is required; fields an older
  version lacks (such as descending index columns before EF Core 7) are `null`.

Already-exported protocol-v0 extractions may be read with
`"inputs": { "snapshot": "snapshots/api.json" }` without trust or an SDK. They
must match the extractor's schema and required API/column data contracts.
Pre-exported extractions are an optional import mode, not the native
implementation.
