using Lib;

namespace Cases;

internal static class GenericNestedCall
{
    public static void Run()
    {
        _ = GenericNested<int>.A.B.C.M();
    }
}
