// Revision A of each member the consumer harness observes (see ../../cases.json);
// ../../after/Lib/Lib.cs is revision B. Each type holds one change.
using System;
using System.Collections.Generic;

namespace Lib;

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
