using Lib;

namespace Cases;

internal static class TupleConstructorParameterDerived
{
    private sealed class Derived() : TupleConstructorParameter((a: 1, b: 2));

    public static void Run()
    {
        _ = new Derived();
    }
}
