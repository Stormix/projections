using Lib;

namespace Cases;

internal static class ConventionOrderReturnAssign
{
    public static void Run()
    {
        unsafe
        {
            delegate* unmanaged[Cdecl, SuppressGCTransition]<int, void>[] pointers = ConventionOrderReturn.M();
            _ = pointers;
        }
    }
}
