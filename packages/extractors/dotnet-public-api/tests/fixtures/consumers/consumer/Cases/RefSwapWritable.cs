using Lib;

namespace Cases;

internal static class RefSwapWritable
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefSwap(ref x);
        int y = 2;
        cell.F = ref y;
        System.GC.KeepAlive(cell.F);
    }
}
