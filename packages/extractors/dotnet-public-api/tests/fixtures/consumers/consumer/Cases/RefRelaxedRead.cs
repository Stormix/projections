using Lib;

namespace Cases;

internal static class RefRelaxedRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefRelaxed(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
