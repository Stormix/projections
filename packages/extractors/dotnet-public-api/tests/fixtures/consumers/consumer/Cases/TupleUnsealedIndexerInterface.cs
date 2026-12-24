using Lib;

namespace Cases;

internal static class TupleUnsealedIndexerInterface
{
    private interface IIndexed
    {
        int this[(int a, int b) p] { get; }
    }

    private sealed class Derived : TupleUnsealedIndexer, IIndexed;

    public static void Run()
    {
        IIndexed derived = new Derived();
        _ = derived[(1, 2)];
    }
}
