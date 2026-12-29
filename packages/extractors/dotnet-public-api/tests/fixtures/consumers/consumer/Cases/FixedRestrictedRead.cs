using Lib;

namespace Cases;

internal static class FixedRestrictedRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new FixedRestricted(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
