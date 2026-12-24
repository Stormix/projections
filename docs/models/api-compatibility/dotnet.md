# .NET: ApiCompat's default mode, reproduced

This page is part of [API compatibility](../api-compatibility.md): the rules for
one ecosystem.

Because ApiCompat requires both compiled assemblies and can't run inside a
sandboxed comparator, we reproduce the rules of
`Microsoft.DotNet.ApiCompatibility` (the engine behind SDK package validation
and `Microsoft.DotNet.ApiCompat.Tool`) in its **default, non-strict mode with
two opt-in rules enabled** (`ApiCompatEnableRuleCannotChangeParameterName` and
`ApiCompatEnableRuleAttributesMustMatch`), since renamed parameters break named
arguments and attributes alter runtime behavior. Facts come from Roslyn after
replaying the project's build, and rule IDs match the
[package validation diagnostic IDs](https://learn.microsoft.com/dotnet/fundamentals/apicompat/diagnostic-ids).

Contract (`dotnet`):

<!-- prettier-ignore -->
| Fact | On | From Roslyn |
|---|---|---|
| `declaration` (`term`) | all | Types: `class` (`class`, `record class`), `struct` (`struct`, `record struct`), `interface`, `enum`, `type` (`delegate`). Members: `method`, `constructor`, `property`, `event`, `field`, `constant` (`const`), `variant` (`enum member`) |
| `visibility` | all | `public`, or `protected` for `protected` and `protected internal` (ApiCompat normalizes it so) |
| `sealed` | types | Effectively sealed: sealed, static, or without an accessible constructor |
| `abstract`, `static` | all | Roslyn's modifiers (a type's `abstract` only for classes) |
| `supertypes` | types | Every ancestor class (`extends`, nearest first, without `System.Object`), then every implemented interface (`implements`, sorted) |
| `underlying` | enums | The underlying integral type |
| `typeParameters` | generic types; generic methods' signatures | Constraints as `class`, `struct`, `unmanaged`, `notnull`, `new()` or a type |
| `type` | properties, fields, events | The type, without nullable annotations |
| `signatures` | methods, indexers | One: `returns` (a method's return type, an indexer's type) and parameters with `variadic` for `params` and `passing`: `value`, `ref`, `out`, `in` or `ref readonly` |
| `access` | properties | Each accessor's visibility: `read` (get), `write` (set), `init` |
| `readonly`, `required` | fields, properties | Roslyn's modifiers |
| `value` | constants, enum members | The constant value as text |
| `attributes` | all, parameters, return values (`returnAttributes`) | Each attribute as Roslyn writes it |
| `native.virtual`, `native.override`, `native.sealed` | members (`sealed` on types too) | The modifiers, which CP0012, CP0013, CP0018, CP0021 and CP0009's reason distinguish |
| `native.generated` | records | The members the compiler generated for it, each as a declaration would be: its `id`, `kind`, a `label` of its name and parameter types (without nullable annotations) and its contract |

A record's compiler-generated members (`Equals`, `GetHashCode`, `ToString`,
`==`, `!=`, `Deconstruct`, `<Clone>$`, `PrintMembers`, `EqualityContract` and
the copy constructor) aren't declarations: the record implies them, and its
type's `native.generated` names them. Its implicit parameterless constructor is
listed, as a class's is, and so are members it writes by hand.

Nullable reference annotations stay in `data.signature` for display but are
stripped from types and parameters: changing them only causes compiler warnings,
and ApiCompat ignores them too.

<!-- prettier-ignore -->
| Rule | Change | Level |
|---|---|---|
| CP0001 | A type is removed | `breaking` (binary, source) |
| CP0002 | A member is removed, or its type changes (the old member is missing) | `breaking` (binary, source); only its unmanaged calling conventions reordered: `breaking` (binary); see [what compiled code sees](#what-compiled-code-sees) |
| CP0005 | An abstract member is added to a type that wasn't effectively sealed | `breaking` (binary, source) |
| CP0006 | A member without a default implementation is added to an interface | `breaking` (binary, source) |
| CP0007 | An ancestor class is removed | `breaking` (binary, source) |
| CP0008 | An implemented interface is removed | `breaking` (binary, source) |
| CP0009 | A type becomes effectively sealed | `breaking` (binary, source) |
| CP0010 | An enum's underlying type changes | `breaking` (binary, source) |
| CP0011 | An enum member's value changes | `breaking` (binary) |
| CP0012 | `virtual` is removed (outside an effectively sealed type), or `abstract` is removed without becoming `virtual` | `breaking` (binary, source); in a type that can't be inherited, removing `virtual` or sealing an override is `compatible` |
| CP0014, CP0015 | An attribute is removed, or its arguments change | `breaking` |
| CP0017 | A parameter is renamed (breaks named arguments) | `breaking` (source) |
| CP0018 | `sealed` is added to an interface member, or a `static abstract` one becomes plain `static` | `breaking` (binary, source) |
| CP0019 | Visibility is reduced (`public` to `protected`) | `breaking` (binary, source) |
| CP0021 | A generic constraint is added, or removed outside a sealed type or non-virtual method | `breaking` (binary, source); removed on a sealed type or non-virtual method: `compatible` |
| CP0013, CP0016, CP0020 | `virtual` added, attribute added, visibility expanded: reported only in strict mode | `compatible` |

Additional rules come from the
[.NET breaking change rules](https://github.com/dotnet/runtime/blob/main/docs/coding-guidelines/breaking-change-rules.md)
(rule names in parentheses):

<!-- prettier-ignore -->
| Change | Level |
|---|---|
| A type's kind changes, such as class to struct (`type-kind`) | `breaking` (binary, source) |
| `static` is added or removed (`static`) | `breaking` (binary, source) |
| An existing member becomes `abstract` (`abstract-added`) | `breaking` (binary, source) |
| A constant's value changes (`constant-value`); compiled consumers keep the old value | `breaking` (binary) |
| A property loses an accessor or changes `set` to `init` (`accessor`); gains one: `additive` | `breaking` (binary, source) |
| A parameter's `ref`, `out` or `in` changes (`ref-kind`) | `breaking` (source) |
| A parameter loses its default value or `params` (`parameter-default`); gains one: `additive`; a default's value changes: `compatible` | `breaking` (source) |
| A field becomes `readonly`, or a property `required` (`readonly`, `required`) | `breaking` (source) |
| A record loses a compiler-generated member (CP0002), such as a no longer positional record's `Deconstruct`; gains one (`generated`): `additive` | `breaking` (binary, source) |
| A generated member a record keeps, writes by hand instead or no longer writes by hand: judged by the member rules above (CP0017 for a parameter renamed) | as those rules say; `compatible` (`generated`) when a caller sees no change |
| A member's type changes only in what the compiler reads and compiled code doesn't: tuple element names, `dynamic` for `object`, `nint` or `nuint` for `System.IntPtr` or `System.UIntPtr` (`compile-time-type`) | `breaking` (source); tuple element names that no caller can see: `compatible` (see [what compiled code sees](#what-compiled-code-sees)) |
| A generic parameter is renamed, or a member's type changes only by such a name (`type-parameter-name`) | `compatible` |
| Only nullable annotations or formatting change (`annotations`) | `compatible` |

Not reproduced: assembly identity (CP0003) and package-level checks (PKV), which
aren't API declarations; members moved up to a base class (ApiCompat accepts
them, whereas the comparator reports removal); and cross-target-framework
comparisons.

## What compiled code sees

A member's type text, as Roslyn writes it, holds some things that only the
compiler reads. Tuple element names, `dynamic` and the native integer names
`nint` and `nuint` are attributes on an unchanged signature, so code compiled
earlier still finds the member: changing only them is never a binary break. The
order of an unmanaged function pointer's calling conventions is the reverse: the
compiler treats them as a set, but a compiled signature lists them in order. So
when a member's type changes (CP0002), the comparator reads its text, without
the names of its generic parameters, and classifies the change by what differs:

<!-- prettier-ignore -->
| What differs | Rule | Classification |
|---|---|---|
| Only the names of generic parameters | `type-parameter-name` | `compatible` |
| Only tuple element names, in a parameter passed by value to a constructor, or to an indexer of a struct or a `sealed` class, outside any generic argument or function pointer | `compile-time-type` | `compatible` |
| Only tuple element names, `dynamic` for `object`, or `nint` and `nuint` for `System.IntPtr` and `System.UIntPtr`, anywhere else | `compile-time-type` | `breaking` (source) |
| Only the order of unmanaged calling conventions | CP0002 | `breaking` (binary) |
| Anything else | CP0002 | `breaking` (binary, source) |

A caller can observe tuple element names wherever the compiler gives the type to
its code: a return value, an `out` variable, a field, a property, an event's
handler, a lambda's parameter (through a generic argument), and an override or
implementation, which must repeat the names. A method's parameter is one of
them, because a method group's type carries it: after `var f = C.M;`,
`Use(f, t => t.a)` infers `t`'s type from `M`'s parameter. Constructors and
indexers have no method group, but a consumer's class that derives from an
indexer's class can override it, or declare an interface the inherited indexer
implements, and either must repeat the names. That includes a class without an
accessible constructor, which a public subclass can open to consumers.

The names of generic parameters are read from the member's own and from up to
eight containing types'. A rename of a generic parameter of a type nested deeper
keeps CP0002, because the rules can't follow an unbounded chain.

Each classification rests on consumers that were compiled against revision A and
run; run again, without recompiling, with B's assembly in place of A's; then
compiled against B. The harness is
[`tests/fixtures/consumers`](../../../packages/extractors/dotnet-public-api/tests/fixtures/consumers)
in `dotnet-public-api`, and its `cases.json` records what each consumer
observes. The opt-in native test runs the harness, checks the observations and
checks that the comparator classifies each change as recorded, never with fewer
break kinds than its consumers observe:

```sh
PROJECTIONS_NATIVE_DOTNET=1 cargo test -p projections-cli --test native_tools native_dotnet_consumers
```

<!-- prettier-ignore -->
| Change (A to B) | Consumer | Without recompiling | Recompiled | Classification |
|---|---|---|---|---|
| Tuple names in a method's parameter | `C.M((1, 2))` | runs | compiles | `breaking` (source) |
| | `var f = C.M; Use(f, t => t.a)` | runs | CS1061 | |
| Tuple names in a constructor's parameter | `new C((1, 2))`, and `base((a: 1, b: 2))` | runs | compiles | `compatible` |
| Tuple names in a sealed type's indexer parameter | `c[(a: 1, b: 2)]` | runs | compiles | `compatible` |
| Tuple names in a virtual indexer's parameter, in a class without an accessible constructor but with a public subclass | `c[(a: 1, b: 2)]`; an override in a class derived from the subclass | runs | compiles; CS8139 | `breaking` (source) |
| Tuple names in a sealed override or non-virtual indexer's parameter, in a class consumers can derive from | `c[(a: 1, b: 2)]`; `class D : C, IIndexed;` | runs | compiles; CS8141 | `breaking` (source) |
| Tuple names in a virtual, overriding or interface indexer's parameter | an override or implementation | runs | CS8139, CS8141 | `breaking` (source) |
| Tuple names in an abstract method's or interface method's parameter | an override or implementation | runs | CS8139, CS8141 | `breaking` (source) |
| Tuple names in a return type, `out` parameter, field, property or event | `.a`, `out var t; t.a`, `E += t => t.a` | runs | CS1061 | `breaking` (source) |
| Tuple names in a `ref` parameter | `var t = (a: 1, b: 2); M(ref t); t.a` | runs | compiles | `breaking` (source), conservatively |
| Tuple names in a generic argument: a parameter's `List<(int a, int b)>` | passing a list; `var f = C.M; Use(f, l => l[0].a)` | runs | compiles; CS1061 | `breaking` (source) |
| Tuple names in a constructor's `Action<(int a, int b)>` | `new C(t => t.a)` | runs | CS1061 | `breaking` (source) |
| Tuple names in a generic return type | `C.M()[0].a` | runs | CS1061 | `breaking` (source) |
| Tuple names in a function pointer's parameter | `C.M(&Target)` | runs | compiles | `breaking` (source), conservatively |
| A method's generic parameter renamed: plain, the second of two, to `@class`, abstract or in a function pointer | `C.M(1)`, an override, `C.M<int>(&Target)` | runs | compiles | `compatible` |
| A type's generic parameter renamed, in a member's function pointer, and in the return type of a member four types deeper | `new C<int>().M(&Target)`, `Outer<int>.A.B.C.M()` | runs | compiles | `compatible` |
| Tuple names in a return type, renamed with the generic parameter one shares a name with (`(int T, int b) M<T>()`) | `C.M<int>().T` | runs | CS1061 | `breaking` (source) |
| `dynamic` return type to `object` | `C.M().Length` | runs | CS1061 | `breaking` (source) |
| `object` to `dynamic` in a function pointer's parameter | `C.M(&Target)` | runs | compiles | `breaking` (source), conservatively |
| `nint` and `nuint` to `System.IntPtr` and `System.UIntPtr`, in a function pointer and a return type, in a `netstandard2.1` library | `C.M(&Target)`, `C.M() + 1` | runs | compiles | `breaking` (source), conservatively |
| Unmanaged calling conventions reordered, in a parameter, either way, and in a return type | `C.M(new delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[0])` | `MissingMethodException` | compiles | `breaking` (binary) |
| Unmanaged calling conventions reordered in an abstract method's parameter | an override | `TypeLoadException` | compiles | `breaking` (binary) |
| Control: `int` return type to `long` | `int n = C.M();` | `MissingMethodException` | CS0266 | `breaking` (binary, source) |

"Conservatively" marks a change that every consumer here still compiles against,
where nothing proves that every consumer would: it keeps the source break. It
never keeps a binary break, since compiled code can't see these changes.
