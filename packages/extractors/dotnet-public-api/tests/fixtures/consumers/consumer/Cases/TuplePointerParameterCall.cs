using Lib;

namespace Cases;

internal static class TuplePointerParameterCall
{
    private static void Target((int a, int b) p) { }

    public static void Run()
    {
        unsafe
        {
            TuplePointerParameter.M(&Target);
        }
    }
}
