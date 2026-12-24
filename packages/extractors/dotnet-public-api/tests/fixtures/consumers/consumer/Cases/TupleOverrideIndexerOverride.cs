using Lib;

namespace Cases;

internal static class TupleOverrideIndexerOverride
{
    private sealed class Derived : TupleOverrideIndexer
    {
        public override int this[(int a, int b) p] => p.a;
    }

    public static void Run()
    {
        TupleOverrideIndexer derived = new Derived();
        _ = derived[(1, 2)];
    }
}
