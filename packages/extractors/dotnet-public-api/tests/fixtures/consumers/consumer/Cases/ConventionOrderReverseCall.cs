using Lib;

namespace Cases;

internal static class ConventionOrderReverseCall
{
    public static void Run()
    {
        unsafe
        {
            ConventionOrderReverse.M(new delegate* unmanaged[SuppressGCTransition, Cdecl]<int, void>[0]);
        }
    }
}
