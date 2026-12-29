// Revision A of each member the consumer harness observes (see ../../cases.json);
// ../../after/Lib/Lib.cs is revision B. Each type holds one change.
using System;
using System.Collections.Generic;

namespace Lib;

public ref struct RefSwap
{
    public ref readonly int F;
    public RefSwap(ref int value) { F = ref value; }
}

public ref struct RefToValue
{
    public ref int F;
    public RefToValue(ref int value) { F = ref value; }
}

public ref struct ValueToRef
{
    public int F;
    public ValueToRef(ref int value) { F = value; }
}

public ref struct RefRelaxed
{
    public ref readonly int F;
    public RefRelaxed(ref int value) { F = ref value; }
}

public ref struct RefRestricted
{
    public ref int F;
    public RefRestricted(ref int value) { F = ref value; }
}

public ref struct FixedRelaxed
{
    public readonly ref readonly int F;
    public FixedRelaxed(ref int value) { F = ref value; }
}

public ref struct FixedRestricted
{
    public readonly ref int F;
    public FixedRestricted(ref int value) { F = ref value; }
}

public ref struct RefFrozen
{
    public ref int F;
    public RefFrozen(ref int value) { F = ref value; }
}

public ref struct RefUnfrozen
{
    public readonly ref int F;
    public RefUnfrozen(ref int value) { F = ref value; }
}

public struct StackValue { public int F; }
public ref struct StackResource { public void Dispose() { } }

// Tuple element names: (a, b) here, (x, y) in B.
public static class TupleMethodParameter { public static void M((int a, int b) p) { } }
public class TupleConstructorParameter { public TupleConstructorParameter((int a, int b) p) { } }
public sealed class TupleIndexerParameter { public int this[(int a, int b) p] => p.Item1; }
public class TupleUnsealedIndexer { public int this[(int a, int b) p] => p.Item1; }
public class TupleVirtualIndexer { public virtual int this[(int a, int b) p] => p.Item1; }
public class TupleOverrideIndexer : TupleVirtualIndexer { public override int this[(int a, int b) p] => p.Item2; }
public class TupleSealedOverrideIndexer : TupleVirtualIndexer { public sealed override int this[(int a, int b) p] => p.Item2; }
public class TupleUnderivableIndexer
{
    internal TupleUnderivableIndexer() { }
    public static TupleUnderivableIndexer Create() => new();
    public virtual int this[(int a, int b) p] => p.Item1;
}
public class TupleUnderivableIndexerSubclass : TupleUnderivableIndexer { }
public interface ITupleIndexer { int this[(int a, int b) p] { get; } }
public abstract class TupleAbstractParameter { public abstract void M((int a, int b) p); }
public interface ITupleParameter { void M((int a, int b) p); }
public static class TupleOutParameter { public static void M(out (int a, int b) p) => p = (1, 2); }
public static class TupleRefParameter { public static void M(ref (int a, int b) p) { } }
public static class TupleReturn { public static (int a, int b) M() => (1, 2); }
public static class TupleField { public static (int a, int b) F = (1, 2); }
public static class TupleProperty { public static (int a, int b) P => (1, 2); }
public static class TupleEvent
{
    public static event Action<(int a, int b)> E;
    public static void Raise() => E?.Invoke((1, 2));
}
public static class TupleNamedLikeGeneric { public static (int T, int b) M<T>() => (1, 2); }
public static class TupleGenericParameter { public static void M(List<(int a, int b)> p) { } }
public class TupleGenericConstructorParameter { public TupleGenericConstructorParameter(Action<(int a, int b)> f) => f((1, 2)); }
public static class TupleGenericReturn { public static List<(int a, int b)> M() => [(1, 2)]; }
public static unsafe class TuplePointerParameter { public static void M(delegate*<(int a, int b), void> p) { } }

// Generic parameter names: T here, U in B.
public static class GenericMethodRename { public static T M<T>(T p) => p; }
public static class GenericSecondRename { public static V M<T, V>(V p) => p; }
public abstract class GenericAbstractRename { public abstract T M<T>(T p); }
public static unsafe class GenericPointerRename { public static void M<T>(delegate*<T, void> p) { } }
public unsafe class GenericTypePointerRename<T> { public void M(delegate*<T, void> p) { } }
public static class GenericKeywordRename { public static T M<T>(T p) => p; }
public class GenericNested<T>
{
    public class A { public class B { public class C { public static T M() => default; } } }
}

// Generic parameters renamed so that a name keeps its text but moves to another place: to another position in its
// list, or from the type's list to the method's. In B, GenericSlotKeep renames A in place, as the control.
public class GenericSlotMove<A, B> { public A Get(A p) => p; }
public class GenericSlotMoveProperty<A, B> { public A Value { get; set; } }
public class GenericScopeMove<T> { public T Read<U>() => default; }
public class GenericSlotKeep<A, B> { public A Get(A p) => p; }

// A generic parameter named like the global type Item (Global.cs): renamed in B while the member keeps returning
// global::Item, and kept in B while the member returns it instead of global::Item. Both texts read `Item` throughout.
public class GenericGlobalRename<Item> { public global::Item Get() => new global::Item(); }
public class GenericGlobalCapture<Item> { public global::Item Get() => new global::Item(); }

// Generic parameters renamed so that a supertype or a constraint keeps its text but names another place: `A` moves
// from the first position to the second. In B, GenericBaseKeep and GenericConstraintKeep rename A in place, as the
// controls.
public interface IGenericMarker<T> { }
public class GenericBaseMove<A, B> : List<A> { }
public class GenericInterfaceMove<A, B> : IGenericMarker<A> { }
public class GenericConstraintMove<A, B> where B : IEquatable<A> { }
public static class GenericMethodConstraintMove { public static void M<A, B>() where B : IEquatable<A> { } }
public class GenericBaseKeep<A> : List<A> { }
public class GenericConstraintKeep<A> where A : IComparable<A> { }
// A constraint that reads `notnull` throughout: the keyword here, a generic parameter named notnull in B.
public class GenericKeywordConstraintMove<X, T> where T : notnull { }

// dynamic and object, swapped in B.
public static class DynamicReturn { public static dynamic M() => "text"; }
public static unsafe class DynamicPointerParameter { public static void M(delegate*<object, void> p) { } }

// Unmanaged calling convention modifiers, reordered in B.
public static unsafe class ConventionOrderParameter { public static void M(delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] p) { } }
public static unsafe class ConventionOrderReverse { public static void M(delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[] p) { } }
public static unsafe class ConventionOrderReturn { public static delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] M() => null; }
public abstract unsafe class ConventionOrderAbstract { public abstract void M(delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] p); }

// Control: int here, long in B.
public static class ControlReturn { public static int M() => 1; }

// `scoped` parameters: removed in B from ScopedRemoved, added in B to the others.
public static class ScopedRemoved { public static Span<int> Make(scoped ref int x) => default; }
public static class ScopedAdded { public static Span<int> Make(ref int x) => default; }
public abstract class ScopedAddedAbstract { public abstract Span<int> Make(ref int x); }
public interface IScopedAdded { Span<int> Make(ref int x); }
