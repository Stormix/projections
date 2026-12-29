using Lib;

namespace Cases;

internal static class RefRestrictedWrite
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefRestricted(ref x);
        cell.F = 2;
        System.GC.KeepAlive(cell.F);
    }
}
