using Lib;

namespace Cases;

internal static class TupleConstructorParameterNew
{
    public static void Run()
    {
        _ = new TupleConstructorParameter((1, 2));
        _ = new TupleConstructorParameter((a: 1, b: 2));
    }
}
