using Lib;

namespace Cases;

internal static class TupleAbstractParameterOverride
{
    private sealed class Derived : TupleAbstractParameter
    {
        public override void M((int a, int b) p) => _ = p.a;
    }

    public static void Run()
    {
        TupleAbstractParameter derived = new Derived();
        derived.M((1, 2));
    }
}
