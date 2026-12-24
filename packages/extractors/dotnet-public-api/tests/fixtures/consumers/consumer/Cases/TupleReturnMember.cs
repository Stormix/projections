using Lib;

namespace Cases;

internal static class TupleReturnMember
{
    public static void Run()
    {
        _ = TupleReturn.M().a;
    }
}
