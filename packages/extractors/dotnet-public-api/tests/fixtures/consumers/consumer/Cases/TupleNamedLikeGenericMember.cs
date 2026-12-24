using Lib;

namespace Cases;

internal static class TupleNamedLikeGenericMember
{
    public static void Run()
    {
        _ = TupleNamedLikeGeneric.M<int>().T;
    }
}
