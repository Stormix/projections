using Lib;

namespace Cases;

internal static class TupleUnderivableIndexerSubclassOverride
{
    private sealed class Derived : TupleUnderivableIndexerSubclass
    {
        public override int this[(int a, int b) p] => p.a;
    }

    public static void Run()
    {
        TupleUnderivableIndexer derived = new Derived();
        _ = derived[(1, 2)];
    }
}
