using Lib;

namespace Cases;

internal static class TupleInterfaceIndexerImplement
{
    private sealed class Implementation : ITupleIndexer
    {
        public int this[(int a, int b) p] => p.a;
    }

    public static void Run()
    {
        ITupleIndexer implementation = new Implementation();
        _ = implementation[(1, 2)];
    }
}
