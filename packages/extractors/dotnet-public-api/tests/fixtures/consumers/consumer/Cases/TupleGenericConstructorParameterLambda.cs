using Lib;

namespace Cases;

internal static class TupleGenericConstructorParameterLambda
{
    public static void Run()
    {
        _ = new TupleGenericConstructorParameter(t => _ = t.a);
    }
}
