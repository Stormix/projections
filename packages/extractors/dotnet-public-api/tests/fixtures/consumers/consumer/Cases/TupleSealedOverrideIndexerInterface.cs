using Lib;

namespace Cases;

internal static class TupleSealedOverrideIndexerInterface
{
    private interface IIndexed
    {
        int this[(int a, int b) p] { get; }
    }

    private sealed class Derived : TupleSealedOverrideIndexer, IIndexed;

    public static void Run()
    {
        IIndexed derived = new Derived();
        _ = derived[(1, 2)];
    }
}
