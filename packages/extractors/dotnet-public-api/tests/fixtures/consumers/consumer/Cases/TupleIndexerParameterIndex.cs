using Lib;

namespace Cases;

internal static class TupleIndexerParameterIndex
{
    public static void Run()
    {
        _ = new TupleIndexerParameter()[(a: 1, b: 2)];
    }
}
