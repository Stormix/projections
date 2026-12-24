using Lib;

namespace Cases;

internal static class TupleGenericReturnMember
{
    public static void Run()
    {
        _ = TupleGenericReturn.M()[0].a;
    }
}
