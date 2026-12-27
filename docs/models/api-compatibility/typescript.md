# TypeScript: assignability over the checker's types

This page is part of [API compatibility](../api-compatibility.md): the rules for
one ecosystem.

TypeScript has no official breaking-change standard. The right theoretical test
is type assignability (`checker.isTypeAssignableTo`), but the checker only
evaluates two types inside the same program while an extractor only sees one
revision. Instead, the extractor records each declaration's types **as the
repository's own checker resolves them**: parameter and return types broken into
union constituents, with each literal noting the primitive it widens to. The
comparator checks assignability over those constituents and returns `unknown`
whenever deeper structural reasoning is needed (distinct object types, generics,
conditional or mapped types).

Contract (`typescript`):

<!-- prettier-ignore -->
| Fact | On | From the checker |
|---|---|---|
| `declaration` (`term`) | all | `function`, `variable`, `class`, `interface`, `alias`, `enum`, `module` (`namespace`), `property`, `method`, `constructor`, `index`, `call` or `construct` |
| `signatures` | functions, methods, constructors, call, construct and index members | In overload order; a rest parameter is `variadic`; an index signature's one parameter is its key |
| `type` | variables, aliases, properties, index members | The type with its union constituents |
| `optional`, `readonly`, `static`, `abstract` | members | The member's modifiers |
| `visibility` | all | `protected` for a `protected` member or constructor; otherwise `public` |
| `supertypes` | classes, interfaces | The heritage clauses' types, as `extends` or `implements` |
| `typeParameters` | classes, interfaces, aliases; signatures | Each generic parameter in order: its name, its constraint and its default (`T extends object = {}`), from whichever merged declaration gives them. A declaration from an extraction before they were recorded has none though its signature writes them, which says nothing about them |
| `native.nominalBrand`, `native.staticNominalBrand` | classes | It has private instance (static) members, so TypeScript compares it nominally |
| `native.privateMembers`, `native.staticPrivateMembers` | nominal classes | Its private instance (static) members' keys as its declaration file writes them, sorted, and `#private` for any number of `#private` members it declares itself. Never their types or values |
| `native.members` | namespaces of types | Its exported members' declaration text, so changing one is a contract change no rule explains (`unknown`) |
| `printed` | all, with the `printed` stage | The declaration as declaration emit prints it: an export's re-export hops, then every declaration merged into it, without the members drawn as entities of their own (a merged value's statics too) or, exported only as a type, its values other than those its types reach (`typeof k`). The built-in doesn't write it yet |

Callable exports keep their call signatures on the export and expose
source-authored compound properties as static member entities, including
components built with `Object.assign`. Type-literal members, object-literal
properties and static assignments in the project's source are compared; members
inherited from callable interfaces or installed library declarations and
properties hidden by an explicit annotation are not added.

Every type is shaped as `{text, union: [{text, primitive?, array?}]}` — the
checker's canonical text plus its union constituents (a single entry for
non-unions), with literal constituents recording the primitive they widen to,
and the language's own arrays recording whether they are `mutable` (`T[]`,
written `Array<T>`) or `readonly` (`readonly T[]`, written `ReadonlyArray<T>`).
Only an array written as one, its elements in its text, records it: one written
by an alias's name is judged where the alias is declared, and a project's own
type with an array's name records nothing. A type alias's constituent is the
type it names, written out, so a change to it changes its constituent too.

Assignability (`S ⊑ T`) holds when the texts match, `T` contains `any` or
`unknown`, `S` is `never`, or every constituent of `S` either matches a
constituent of `T`, is a literal of a primitive in `T`, or is a mutable array
(`Array<E>`) whose readonly array of the same elements (`ReadonlyArray<E>`) is
in `T`. It fails **provably** when a constituent of `S` is a primitive or
literal and every constituent of `T` is too, with none accepting it, or when a
constituent of `S` is a readonly array and every constituent of `T` is a
primitive, a literal or a mutable array, which has methods that write (`push`) a
readonly array lacks. So a parameter may become readonly, but not stop being
readonly, and a return type or a written property may not become readonly. A
rest parameter collects its arguments into a new array, so whether that array is
readonly never reaches a caller: two rest parameters' types are compared as
mutable arrays. Everything else stays undecided.

<!-- prettier-ignore -->
| Rule | Change | Level |
|---|---|---|
| `required-parameter-added`, `parameter-removed` | A call that worked has too few or too many arguments | `breaking` |
| `parameter-narrowed` | An old argument type isn't assignable to the new parameter | `breaking` |
| `return-widened` | The new return type isn't assignable to the old one | `breaking` |
| `parameter-added`, `parameter-widened` | An optional parameter is added, or a parameter accepts more | `additive` |
| `parameter-optional` | A required parameter becomes optional: calls may omit it | `additive` |
| `parameter-renamed` | A parameter is renamed: TypeScript passes arguments by position | `compatible` |
| `return-narrowed` | The return type is narrower | `compatible` |
| `overloads` | Overloads are added, removed or reordered | `unknown`, unless each old overload is matched |
| `member-added` | A required property or method is added to an interface (implementers and object literals must add it), an abstract member to a class, or an index signature | `breaking` |
| `member-added` | An optional interface member, or a class member | `additive` |
| `optionality` | A property becomes required (producers break) or optional (readers break) | `breaking` |
| `readonly` | A property becomes `readonly` | `breaking`; removing it: `compatible` |
| `property-type` | A mutable property's type changes (read and written, so it must be identical) | `breaking` when provably different, else `unknown` |
| `alias-widened` | An alias accepts more (a union gains a member): exhaustive checks over it may fail | `additive` |
| `alias-narrowed` | An alias accepts less | `breaking` |
| `alias-readonly` | An array an alias allows becomes readonly: code that writes to its values fails | `breaking` |
| `parameter-rest` | A parameter becomes, or stops being, a rest parameter, so it takes its arguments differently | `unknown` |
| `abstract`, `static`, `protected` | A class becomes abstract, a member changes static-ness or becomes protected | `breaking` |
| `heritage` | A base or implemented type is removed; added: `additive` | `breaking` |
| `private-member-added` | A class gains a `private` (static) member's name: a consumer's subclass that declares a member of that name fails (TS2415, TS2417). Gaining `#private` members while nominal: `unknown` (see below) | `breaking` |
| `private-member-removed` | A class loses a `private` (static) member's name: code reading it with bracket access, which `private` allows, fails (TS7053). `unknown` when a public or protected member of the name, or an index signature, still answers it; losing `#private` members while nominal: `compatible` | `breaking` |
| `type-parameter-default` | A generic parameter's default changes or goes: code leaving the argument out gets another type or fails. Gaining one: `additive`, or `unknown` for a class, where `new` may infer the default. Changed while naming a renamed parameter: `unknown`, as the rename may be all that changed (`U = T` to `U = V`) | `breaking` |
| `type-parameter-added` | A generic parameter is added without a default: code naming the type without it fails. With a default: `additive` | `breaking` |
| `type-parameter-removed` | A generic parameter is removed: code passing it fails | `breaking` |
| `type-parameter-renamed` | A generic parameter is renamed. A use may not follow it, or a name may now bind another type (an outer `T` the parameter shadowed), and the rules can't see the uses | `unknown` |
| `type-parameter-constraint` | A generic parameter's constraint changes, which may admit more or fewer arguments | `unknown` |

A class's private member names are compared only when both extractions list
them: a class with the brand but no names comes from an extraction from before
they were recorded, and says nothing. `#private` members' names never reach a
consumer, so gaining them while the class stays nominal matters only when its
other private members are all inherited: a value of its base class was
assignable to it, and no longer is. The names can't tell, so it's `unknown`.

Not reproduced: structural comparison between two different object types,
generic instantiation, conditional/mapped/template-literal types, and overload
resolution beyond pairwise matching. Those all report `unknown`.
