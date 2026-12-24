using Lib;

namespace Cases;

internal static class TupleSealedOverrideIndexerIndex
{
    private sealed class Derived : TupleSealedOverrideIndexer;

    public static void Run()
    {
        _ = new TupleSealedOverrideIndexer()[(a: 1, b: 2)];
        _ = new Derived()[(1, 2)];
    }
}
