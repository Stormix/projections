using Lib;

namespace Cases;

internal static class TupleGenericParameterPass
{
    public static void Run()
    {
        TupleGenericParameter.M([(1, 2)]);
    }
}
