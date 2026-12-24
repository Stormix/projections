using Lib;

namespace Cases;

internal static class TupleRefParameterRef
{
    public static void Run()
    {
        var t = (a: 1, b: 2);
        TupleRefParameter.M(ref t);
        _ = t.a;
    }
}
