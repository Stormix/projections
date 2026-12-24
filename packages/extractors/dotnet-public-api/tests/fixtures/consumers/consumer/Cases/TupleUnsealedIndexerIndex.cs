using Lib;

namespace Cases;

internal static class TupleUnsealedIndexerIndex
{
    public static void Run()
    {
        _ = new TupleUnsealedIndexer()[(a: 1, b: 2)];
    }
}
