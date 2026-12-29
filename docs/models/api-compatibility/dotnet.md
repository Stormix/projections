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
| `native.refLike` | non-record structs | `true` for a ref struct. When absent, read the struct header in the signature, including `readonly ref struct`. |
| `abstract`, `static` | all | Roslyn's modifiers (a type's `abstract` only for classes) |
| `supertypes` | types | Every ancestor class (`extends`, nearest first, without `System.Object`), then every implemented interface (`implements`, sorted) |
| `underlying` | enums | The underlying integral type |
| `typeParameters` | generic types; generic methods' signatures | Constraints as `class`, `struct`, `unmanaged`, `notnull`, `new()` or a type |
| `type` | properties, fields, events | The type, without nullable annotations |
| `signatures` | methods, indexers | One: `returns` (a method's return type, an indexer's type) and parameters with `variadic` for `params` and `passing`: `value`, `ref`, `out`, `in` or `ref readonly` |
| `access` | properties | Each accessor's visibility: `read` (get), `write` (set), `init` |
| `readonly`, `required` | fields, properties | Roslyn's modifiers |
| `native.fieldRefKind` | instance fields in structs | `ref` or `ref readonly` only for references. `readonly` separately prevents rebinding. When the fact is absent, read the leading modifiers in the field signature, not `ref` inside a function pointer. Class and static fields store values. |
| `value` | constants, enum members | The constant value as text |
| `attributes` | all, parameters, return values (`returnAttributes`) | Each attribute as Roslyn writes it |
| `native.virtual`, `native.override`, `native.sealed` | members (`sealed` on types too) | The modifiers, which CP0012, CP0013, CP0018, CP0021 and CP0009's reason distinguish |
| `native.scoped` | methods, indexers | The names of the parameters declared `scoped`, but not an `out` parameter's, which is `scoped` without saying so (see [`scoped` parameters](#scoped-parameters)) |
| `native.generated` | records | The members the compiler generated for it, each as a declaration would be: its `id`, `kind`, a `label` of its name and parameter types (without nullable annotations) and its contract |
| `native.placed` | members and types that can name a generic parameter (their own or a containing type's) | The types they name, with each generic parameter written as its place (see [what compiled code sees](#what-compiled-code-sees)): a member's `type`, `returns` and `parameters`, a type's `supertypes`, and their generic parameters' `constraints` |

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
| CP0007 | An ancestor class is removed, or keeps its text while a generic parameter it names moves | `breaking` (binary, source) |
| CP0008 | An implemented interface is removed, or keeps its text while a generic parameter it names moves | `breaking` (binary, source) |
| CP0009 | A type becomes effectively sealed | `breaking` (binary, source) |
| CP0010 | An enum's underlying type changes | `breaking` (binary, source) |
| CP0011 | An enum member's value changes | `breaking` (binary) |
| CP0012 | `virtual` is removed (outside an effectively sealed type), or `abstract` is removed without becoming `virtual` | `breaking` (binary, source); in a type that can't be inherited, removing `virtual` or sealing an override is `compatible` |
| CP0014, CP0015 | An attribute is removed, or its arguments change | `breaking` |
| CP0017 | A parameter is renamed (breaks named arguments) | `breaking` (source) |
| CP0018 | `sealed` is added to an interface member, or a `static abstract` one becomes plain `static` | `breaking` (binary, source) |
| CP0019 | Visibility is reduced (`public` to `protected`) | `breaking` (binary, source) |
| CP0021 | A generic constraint is added, removed outside a sealed type or non-virtual method, or keeps its text while a generic parameter it names moves | `breaking` (binary, source); removed on a sealed type or non-virtual method: `compatible` |
| CP0013, CP0016, CP0020 | `virtual` added, attribute added, visibility expanded: reported only in strict mode | `compatible` |

Additional rules come from the
[.NET breaking change rules](https://github.com/dotnet/runtime/blob/main/docs/coding-guidelines/breaking-change-rules.md)
(rule names in parentheses):

<!-- prettier-ignore -->
| Change | Level |
|---|---|
| A type's kind changes, such as class to struct (`type-kind`) | `breaking` (binary, source) |
| A struct becomes a `ref struct` (`ref-like`): existing callers can no longer box it, allocate arrays of it or store it in a class | `breaking` (binary, source) |
| A struct stops being ref-like: `scoped` value parameters become invalid and pattern-based `using` can stop compiling without `IDisposable` | `breaking` (source); `unknown` if only one side has usable evidence |
| `static` is added or removed (`static`) | `breaking` (binary, source) |
| An existing member becomes `abstract` (`abstract-added`) | `breaking` (binary, source) |
| A constant's value changes (`constant-value`); compiled consumers keep the old value | `breaking` (binary) |
| A property loses an accessor or changes `set` to `init` (`accessor`); gains one: `additive` | `breaking` (binary, source) |
| A parameter's `ref`, `out` or `in` changes (`ref-kind`) | `breaking` (source) |
| A parameter loses `scoped`, or gains it on a member a consumer can override or implement (`scoped`); see [`scoped` parameters](#scoped-parameters) | `breaking` (source); gained on any other member: `compatible` |
| A parameter loses its default value or `params` (`parameter-default`); gains one: `additive`; a default's value changes: `compatible` | `breaking` (source) |
| A field becomes `readonly`, or a property `required` (`readonly`, `required`) | `breaking` (source) |
| A field changes between a value and a reference (`CP0002`) | `breaking` (binary and source) |
| A reference loses write access, or a rebindable reference now requires a writable target (`compile-time-type`) | `breaking` (source) |
| A `readonly ref readonly` field becomes `readonly ref` (`compile-time-type`) | `compatible`: callers could not rebind it and can now write through it |
| A record loses a compiler-generated member (CP0002), such as a no longer positional record's `Deconstruct`; gains one (`generated`): `additive` | `breaking` (binary, source) |
| A generated member a record keeps, writes by hand instead or no longer writes by hand: judged by the member rules above (CP0017 for a parameter renamed) | as those rules say; `compatible` (`generated`) when a caller sees no change |
| A member's type changes only in what the compiler reads and compiled code doesn't: tuple element names, `dynamic` for `object`, `nint` or `nuint` for `System.IntPtr` or `System.UIntPtr` (`compile-time-type`) | `breaking` (source); tuple element names that no caller can see: `compatible` (see [what compiled code sees](#what-compiled-code-sees)) |
| A generic parameter is renamed, or a member's type, a supertype or a constraint changes only by such a name, with every generic parameter it names keeping its place (`type-parameter-name`) | `compatible` |
| Only nullable annotations or formatting change (`annotations`) | `compatible` |

Not reproduced: assembly identity (CP0003) and package-level checks (PKV), which
aren't API declarations; members moved up to a base class (ApiCompat accepts
them, whereas the comparator reports removal); and cross-target-framework
comparisons.

## `scoped` parameters

A `scoped` parameter promises that what the member returns or writes can't
capture the argument. Without it, a caller that lets the result escape after
passing a local no longer compiles (CS8347). With it, a caller loses nothing,
but an override or implementation must declare it too (CS8987). The compiler
reports either only where the member returns or writes something that could
capture the argument, such as a `Span<T>` or a `ref`. The rules don't read which
types can, so both are source breaks wherever they apply.

An older extraction doesn't record `native.scoped`. Without it, the rules read
`scoped` from `data.signature`, where Roslyn writes it, so an older extraction
and a newer one of the same member find the same `scoped` parameters, and the
member is `compatible` (`scoped`), never `unknown`.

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
from Roslyn's binding: each generic parameter is written `` `depth.position ``,
where depth 0 is the member's or type's own and each further one a type around
it (1 a member's declaring type, or a nested type's containing type), and each
list is in the order of the contract's. An extraction without it, such as an
older one or one written by hand, falls back to the names: those of the member's
or type's own generic parameters and of up to eight containing types'. Then a
generic parameter that shares a name with a type in scope can be misread, and a
rename of a generic parameter of a type nested deeper is still a break (CP0002,
or CP0007, CP0008 or CP0021 in a type's supertypes and constraints), because the
rules can't follow an unbounded chain. When only one side has `native.placed`,
as beside an older extraction, both sides are read from the names, and
`native.placed` alone is no change. The same holds for its `supertypes` and
`constraints`, which an older extraction's `native.placed` doesn't have.

A type's supertypes and its generic parameters' constraints (a generic method's
too) are compared by place the same way. From `Derived<A, B> : List<A>` to
`Derived<T, A> : List<A>`, the base type reads `List<A>` on both sides, but it
names the type's second generic parameter instead of its first, so
`List<string> l = new Derived<string, int>();` no longer compiles and a cast
compiled earlier throws `InvalidCastException`. A supertype or constraint is
lost or gained when no supertype or constraint on the other side names the same
places, and renamed when one does under other names:

<!-- prettier-ignore -->
| What differs | Rule | Classification |
|---|---|---|
| Only the names of generic parameters, each in the same place | `type-parameter-name` | `compatible` |
| Nothing in a base type's text, but a generic parameter it names is in another place | CP0007 | `breaking` (binary, source) |
| Nothing in an implemented interface's text, but a generic parameter it names is in another place | CP0008 | `breaking` (binary, source) |
| Nothing in a constraint's text, but a generic parameter it names is in another place | CP0021 | `breaking` (binary, source) |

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
| A base type that still reads `List<A>` while `A` moves from first to second (`C<A, B> : List<A>` to `C<T, A> : List<A>`) | `(List<string>)(object)new C<string, int>()`, `List<string> l = new C<string, int>();` | `InvalidCastException` | CS0029 | `breaking` (binary, source) |
| An implemented interface that still reads `I<A>` while `A` moves from first to second | `(I<string>)(object)new C<string, int>()`, `I<string> i = new C<string, int>();` | `InvalidCastException` | CS0266 | `breaking` (binary, source) |
| A type's constraint that still reads `IEquatable<A>` while `A` moves from first to second (`C<A, B> where B : IEquatable<A>` to `C<T, A> where A : IEquatable<A>`) | `new C<string, Text>()`, where `Text : IEquatable<string>` | `TypeLoadException` | CS0311 | `breaking` (binary, source) |
| The same in a generic method's constraint | `C.M<string, Text>()` | `VerificationException` | CS0311 | `breaking` (binary, source) |
| A constraint that reads `notnull` on both sides: the keyword, then a generic parameter named `notnull` (`C<X, T> where T : notnull` to `C<@notnull, T> where T : @notnull`) | `new C<string, int>()` | `TypeLoadException` | CS0315 | `breaking` (binary, source) |
| Control: a type's generic parameter renamed in place, in its base type and constraint (`C<A> : List<A>` to `C<T> : List<T>`, `where A : IComparable<A>` to `where T : IComparable<T>`) | `List<string> l = new C<string>();`, `new D<int>()` | runs | compiles | `compatible` |
| Tuple names in a return type, renamed with the generic parameter one shares a name with (`(int T, int b) M<T>()`) | `C.M<int>().T` | runs | CS1061 | `breaking` (source) |
| `dynamic` return type to `object` | `C.M().Length` | runs | CS1061 | `breaking` (source) |
| `object` to `dynamic` in a function pointer's parameter | `C.M(&Target)` | runs | compiles | `breaking` (source), conservatively |
| `nint` and `nuint` to `System.IntPtr` and `System.UIntPtr`, in a function pointer and a return type, in a `netstandard2.1` library | `C.M(&Target)`, `C.M() + 1` | runs | compiles | `breaking` (source), conservatively |
| Unmanaged calling conventions reordered, in a parameter, either way, and in a return type | `C.M(new delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[0])` | `MissingMethodException` | compiles | `breaking` (binary) |
| Unmanaged calling conventions reordered in an abstract method's parameter | an override | `TypeLoadException` | compiles | `breaking` (binary) |
| `scoped` removed from a `ref` parameter of a method that returns `Span<int>` | `int local = 0; return C.Make(ref local);` | runs | CS8347 | `breaking` (source) |
| `scoped` added to a `ref` parameter of a static method | `C.Make(ref local)` | runs | compiles | `compatible` |
| `scoped` added to a `ref` parameter of an abstract method or an interface method | an override or implementation | runs | CS8987 | `breaking` (source) |
| Control: `int` return type to `long` | `int n = C.M();` | `MissingMethodException` | CS0266 | `breaking` (binary, source) |

"Conservatively" marks a change that every consumer here still compiles against,
where nothing proves that every consumer would: it keeps the source break. It
never keeps a binary break, since compiled code can't see these changes.
