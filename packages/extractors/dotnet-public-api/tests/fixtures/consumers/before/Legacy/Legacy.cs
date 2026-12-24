// Revision A of the native integer members the consumer harness observes; ../../after/Legacy/Legacy.cs is B.
namespace Legacy;

// nint and nuint here, System.IntPtr and System.UIntPtr in B.
public static unsafe class NativeIntegerPointerParameter { public static void M(delegate*<nint, nuint, void> p) { } }
public static class NativeIntegerReturn { public static nint M() => 1; }
