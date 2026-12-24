using Lib;

namespace Cases;

internal static class DynamicPointerParameterCall
{
    private static void Target(object p) { }

    public static void Run()
    {
        unsafe
        {
            DynamicPointerParameter.M(&Target);
        }
    }
}
