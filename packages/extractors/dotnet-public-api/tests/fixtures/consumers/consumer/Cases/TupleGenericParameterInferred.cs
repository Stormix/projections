using Lib;
using Harness;

namespace Cases;

internal static class TupleGenericParameterInferred
{
    public static void Run()
    {
        var f = TupleGenericParameter.M;
        Infer.Use(f, list => list[0].a);
    }
}
