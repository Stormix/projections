using Lib;
using Harness;

namespace Cases;

internal static class TupleMethodParameterInferred
{
    public static void Run()
    {
        var f = TupleMethodParameter.M;
        Infer.Use(f, t => t.a);
    }
}
