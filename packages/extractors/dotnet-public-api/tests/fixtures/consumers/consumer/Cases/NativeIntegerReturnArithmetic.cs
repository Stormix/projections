using Legacy;

namespace Cases;

internal static class NativeIntegerReturnArithmetic
{
    public static void Run()
    {
        nint value = NativeIntegerReturn.M() + 1;
        _ = value;
    }
}
