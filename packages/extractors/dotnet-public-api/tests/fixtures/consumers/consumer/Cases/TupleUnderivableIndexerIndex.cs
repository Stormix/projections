using Lib;

namespace Cases;

internal static class TupleUnderivableIndexerIndex
{
    public static void Run()
    {
        _ = TupleUnderivableIndexer.Create()[(a: 1, b: 2)];
    }
}
