// Revision B of the native integer members the consumer harness observes; ../../before/Legacy/Legacy.cs is A.
namespace Legacy;

// System.IntPtr and System.UIntPtr here, nint and nuint in A.
public static unsafe class NativeIntegerPointerParameter { public static void M(delegate*<System.IntPtr, System.UIntPtr, void> p) { } }
public static class NativeIntegerReturn { public static System.IntPtr M() => (System.IntPtr)1; }
