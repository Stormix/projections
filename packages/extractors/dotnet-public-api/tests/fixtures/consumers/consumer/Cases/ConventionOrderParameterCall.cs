using Lib;

namespace Cases;

internal static class ConventionOrderParameterCall
{
    public static void Run()
    {
        unsafe
        {
            ConventionOrderParameter.M(new delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[0]);
        }
    }
}
