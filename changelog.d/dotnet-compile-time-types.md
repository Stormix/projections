---
section: fixes
credit: @joefeser
---

- **`api-compatibility` says which kind of break a .NET member's type change is, instead of always both** (#1801, reported in #1783). CP0002 called every change to a member's type a binary and a source break. A change only in tuple element names, `dynamic` for `object`, or `nint` and `nuint` for `System.IntPtr` and `System.UIntPtr` is now a source break alone (`compile-time-type`): code compiled earlier still runs. Tuple element names in the parameter of a constructor, or of an indexer of a struct or a `sealed` class, outside any generic argument or function pointer, are `compatible`, because no consumer can see them. A method's parameter stays a source break: after `var f = C.M;`, a lambda can be given its tuple names. Only reordering a function pointer's unmanaged calling conventions is a binary break alone (CP0002), because recompiled code accepts it. Renaming a generic parameter is `compatible` (`type-parameter-name`). Every other type change is still both. Consumers compiled and run against each change back each classification ([what compiled code sees](docs/models/api-compatibility/dotnet.md#what-compiled-code-sees)).
