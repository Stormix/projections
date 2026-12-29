// Revision B of each member the consumer harness observes (see ../../cases.json);
// ../../before/Lib/Lib.cs is revision A. Each type holds one change.
using System;
using System.Collections.Generic;

namespace Lib;

public ref struct RefSwap
{
    public readonly ref int F;
    public RefSwap(ref int value) { F = ref value; }
}

public ref struct RefToValue
{
    public int F;
    public RefToValue(ref int value) { F = value; }
}

public ref struct ValueToRef
{
    public ref int F;
    public ValueToRef(ref int value) { F = ref value; }
}

public ref struct RefRelaxed
{
    public ref int F;
    public RefRelaxed(ref int value) { F = ref value; }
}

public ref struct RefRestricted
{
    public ref readonly int F;
    public RefRestricted(ref int value) { F = ref value; }
}

public ref struct FixedRelaxed
{
    public readonly ref int F;
    public FixedRelaxed(ref int value) { F = ref value; }
}

public ref struct FixedRestricted
{
    public readonly ref readonly int F;
    public FixedRestricted(ref int value) { F = ref value; }
}

public ref struct RefFrozen
{
    public readonly ref int F;
    public RefFrozen(ref int value) { F = ref value; }
}

public ref struct RefUnfrozen
{
    public ref int F;
    public RefUnfrozen(ref int value) { F = ref value; }
}

public ref struct StackValue { public int F; }
public struct StackResource { public void Dispose() { } }

// Tuple element names: (x, y) here, (a, b) in A.
public static class TupleMethodParameter { public static void M((int x, int y) p) { } }
public class TupleConstructorParameter { public TupleConstructorParameter((int x, int y) p) { } }
public sealed class TupleIndexerParameter { public int this[(int x, int y) p] => p.Item1; }
public class TupleUnsealedIndexer { public int this[(int x, int y) p] => p.Item1; }
public class TupleVirtualIndexer { public virtual int this[(int x, int y) p] => p.Item1; }
public class TupleOverrideIndexer : TupleVirtualIndexer { public override int this[(int x, int y) p] => p.Item2; }
public class TupleSealedOverrideIndexer : TupleVirtualIndexer { public sealed override int this[(int x, int y) p] => p.Item2; }
public class TupleUnderivableIndexer
{
    internal TupleUnderivableIndexer() { }
    public static TupleUnderivableIndexer Create() => new();
    public virtual int this[(int x, int y) p] => p.Item1;
}
public class TupleUnderivableIndexerSubclass : TupleUnderivableIndexer { }
public interface ITupleIndexer { int this[(int x, int y) p] { get; } }
public abstract class TupleAbstractParameter { public abstract void M((int x, int y) p); }
public interface ITupleParameter { void M((int x, int y) p); }
public static class TupleOutParameter { public static void M(out (int x, int y) p) => p = (1, 2); }
public static class TupleRefParameter { public static void M(ref (int x, int y) p) { } }
public static class TupleReturn { public static (int x, int y) M() => (1, 2); }
public static class TupleField { public static (int x, int y) F = (1, 2); }
public static class TupleProperty { public static (int x, int y) P => (1, 2); }
public static class TupleEvent
{
    public static event Action<(int x, int y)> E;
    public static void Raise() => E?.Invoke((1, 2));
}
public static class TupleNamedLikeGeneric { public static (int U, int b) M<U>() => (1, 2); }
public static class TupleGenericParameter { public static void M(List<(int x, int y)> p) { } }
public class TupleGenericConstructorParameter { public TupleGenericConstructorParameter(Action<(int x, int y)> f) => f((1, 2)); }
public static class TupleGenericReturn { public static List<(int x, int y)> M() => [(1, 2)]; }
public static unsafe class TuplePointerParameter { public static void M(delegate*<(int x, int y), void> p) { } }

// Generic parameter names: U here, T in A.
public static class GenericMethodRename { public static U M<U>(U p) => p; }
public static class GenericSecondRename { public static W M<T, W>(W p) => p; }
public abstract class GenericAbstractRename { public abstract U M<U>(U p); }
public static unsafe class GenericPointerRename { public static void M<U>(delegate*<U, void> p) { } }
public unsafe class GenericTypePointerRename<U> { public void M(delegate*<U, void> p) { } }
public static class GenericKeywordRename { public static @class M<@class>(@class p) => p; }
public class GenericNested<U>
{
    public class A { public class B { public class C { public static U M() => default; } } }
}

// Generic parameters renamed so that a name keeps its text but moves to another place: A to the second position, T
// from the type's list to the method's. GenericSlotKeep renames A to T in place, as the control.
public class GenericSlotMove<T, A> { public A Get(T p) => default; }
public class GenericSlotMoveProperty<T, A> { public A Value { get; set; } }
public class GenericScopeMove<V> { public T Read<T>() => default; }
public class GenericSlotKeep<T, B> { public T Get(T p) => p; }

// A generic parameter named like the global type Item (Global.cs): Item renamed to T while the member keeps returning
// global::Item, and Item kept while the member returns it instead of global::Item. Both texts read `Item` throughout.
public class GenericGlobalRename<T> { public Item Get() => new Item(); }
public class GenericGlobalCapture<Item> { public Item Get() => default; }

// Generic parameters renamed so that a supertype or a constraint keeps its text but names another place: `A` moves
// from the first position to the second. GenericBaseKeep and GenericConstraintKeep rename A in place, as the controls.
public interface IGenericMarker<T> { }
public class GenericBaseMove<T, A> : List<A> { }
public class GenericInterfaceMove<T, A> : IGenericMarker<A> { }
public class GenericConstraintMove<T, A> where A : IEquatable<A> { }
public static class GenericMethodConstraintMove { public static void M<T, A>() where A : IEquatable<A> { } }
public class GenericBaseKeep<T> : List<T> { }
public class GenericConstraintKeep<T> where T : IComparable<T> { }
// A constraint that reads `notnull` throughout: a generic parameter named notnull here, the keyword in A.
public class GenericKeywordConstraintMove<@notnull, T> where T : @notnull { }

// dynamic and object, swapped from A.
public static class DynamicReturn { public static object M() => "text"; }
public static unsafe class DynamicPointerParameter { public static void M(delegate*<dynamic, void> p) { } }

// Unmanaged calling convention modifiers, reordered from A.
public static unsafe class ConventionOrderParameter { public static void M(delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[] p) { } }
public static unsafe class ConventionOrderReverse { public static void M(delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] p) { } }
public static unsafe class ConventionOrderReturn { public static delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[] M() => null; }
public abstract unsafe class ConventionOrderAbstract { public abstract void M(delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[] p); }

// Control: long here, int in A.
public static class ControlReturn { public static long M() => 1; }

// `scoped` parameters: removed from ScopedRemoved, added to the others, which A declares without it.
public static class ScopedRemoved { public static Span<int> Make(ref int x) => default; }
public static class ScopedAdded { public static Span<int> Make(scoped ref int x) => default; }
public abstract class ScopedAddedAbstract { public abstract Span<int> Make(scoped ref int x); }
public interface IScopedAdded { Span<int> Make(scoped ref int x); }
