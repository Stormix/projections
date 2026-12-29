using Lib;

namespace Cases;

internal static class FixedRestrictedWrite
{
    public static void Run()
    {
        int x = 1;
        var cell = new FixedRestricted(ref x);
        cell.F = 2;
        System.GC.KeepAlive(cell.F);
    }
}
