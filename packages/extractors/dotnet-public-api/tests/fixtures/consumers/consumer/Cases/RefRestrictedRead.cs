using Lib;

namespace Cases;

internal static class RefRestrictedRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefRestricted(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
