using Lib;

namespace Cases;

internal static class FixedRelaxedRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new FixedRelaxed(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
