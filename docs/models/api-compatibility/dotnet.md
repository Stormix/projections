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
| `native.placed` | members that can name a generic parameter (their own or a containing type's) | Their `type`, what they `returns` and their `parameters`' types, each as its text with every generic parameter written as its place, `` `depth.position `` (depth 0 the member's own, 1 its declaring type's, then each type further out), from what each name binds to |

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
| A generic parameter is renamed, or a member's type changes only by such a name, with every generic parameter it names keeping its place (`type-parameter-name`) | `compatible` |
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
when a member's type changes (CP0002), the comparator reads its text with each
generic parameter's name replaced by its place, the scope that declares it and
its position there, and classifies the change by what differs. It reads every
type this way, even one whose text didn't change: from `Box<A, B>` to
`Box<T, A>`, a return type that still reads `A` names the type's second generic
parameter instead of its first, which compiled code and the compiler both see:

<!-- prettier-ignore -->
| What differs | Rule | Classification |
|---|---|---|
| Only the names of generic parameters, each in the same place | `type-parameter-name` | `compatible` |
| Nothing in the text, but a generic parameter it names is in another place | CP0002 | `breaking` (binary, source) |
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

A type's text can't say what each name binds to: Roslyn writes `global::Item` as
`Item`, just like a generic parameter named `Item`. So the comparator reads each
generic parameter's place from `native.placed`, which `dotnet-public-api` takes
from Roslyn's binding. An extraction without it, such as an older one or one
written by hand, falls back to the names: those of the member's own generic
parameters and of up to eight containing types'. Then a generic parameter that
shares a name with a type in scope can be misread, and a rename of a generic
parameter of a type nested deeper keeps CP0002, because the rules can't follow
an unbounded chain. When only one side has `native.placed`, as beside an older
extraction, both sides are read from the names, and `native.placed` alone is no
change.

Places are read only for a member's types. A type's supertypes and its generic
parameters' constraints are still compared by text, so a generic parameter that
keeps its name but moves there goes unseen: from `Derived<A, B> : List<A>` to
`Derived<T, A> : List<A>`, the base type reads `List<A>` on both sides
([#1836](https://github.com/githubnext/projections/issues/1836)).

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
| A type's generic parameters renamed so that `A` moves from first to second (`Box<A, B>` to `Box<T, A>`), in a return type and a property's type that still read `A` | `string s = new C<string, int>().Get("text");`, `string s = new C<string, int>().Value;` | `MissingMethodException` | CS0029 | `breaking` (binary, source) |
| A return type that still reads `T` while `T` moves from the type's generic parameters to the method's (`C<T>.Read<U>(): T` to `C<V>.Read<T>(): T`) | `int n = new C<int>().Read<string>();` | `MissingMethodException` | CS0029 | `breaking` (binary, source) |
| Control: a type's first generic parameter renamed in place (`A Get(A)` in `C<A, B>` to `T Get(T)` in `C<T, B>`) | `new C<string, int>().Get("text")`, as a method group too | runs | compiles | `compatible` |
| A generic parameter `Item` renamed to `T` while the member keeps returning `global::Item`, a global type: both texts read `Item` | `global::Item i = new C<int>().Get();` | runs | compiles | `compatible` |
| A member of `C<Item>` that returned `global::Item` returns the generic parameter `Item`: both texts read `Item` | `global::Item i = new C<int>().Get();` | `MissingMethodException` | CS0029 | `breaking` (binary, source) |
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
