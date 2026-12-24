using Lib;

namespace Cases;

internal static class DynamicReturnMember
{
    public static void Run()
    {
        int length = DynamicReturn.M().Length;
        _ = length;
    }
}
