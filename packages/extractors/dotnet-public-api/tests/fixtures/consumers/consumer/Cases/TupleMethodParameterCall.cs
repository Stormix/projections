using Lib;

namespace Cases;

internal static class TupleMethodParameterCall
{
    public static void Run()
    {
        TupleMethodParameter.M((1, 2));
        TupleMethodParameter.M((a: 1, b: 2));
    }
}
