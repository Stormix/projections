using Lib;

namespace Cases;

internal static class TupleVirtualIndexerOverride
{
    private sealed class Derived : TupleVirtualIndexer
    {
        public override int this[(int a, int b) p] => p.a;
    }

    public static void Run()
    {
        TupleVirtualIndexer derived = new Derived();
        _ = derived[(1, 2)];
    }
}
