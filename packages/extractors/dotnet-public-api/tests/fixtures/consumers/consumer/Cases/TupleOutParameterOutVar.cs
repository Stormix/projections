using Lib;

namespace Cases;

internal static class TupleOutParameterOutVar
{
    public static void Run()
    {
        TupleOutParameter.M(out var t);
        _ = t.a;
    }
}
