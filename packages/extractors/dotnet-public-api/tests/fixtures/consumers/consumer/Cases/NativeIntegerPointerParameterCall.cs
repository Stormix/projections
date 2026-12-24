using Legacy;

namespace Cases;

internal static class NativeIntegerPointerParameterCall
{
    private static void Target(nint a, nuint b) { }

    public static void Run()
    {
        unsafe
        {
            NativeIntegerPointerParameter.M(&Target);
        }
    }
}
