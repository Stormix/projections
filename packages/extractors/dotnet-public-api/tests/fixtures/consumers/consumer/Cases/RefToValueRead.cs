using Lib;

namespace Cases;

internal static class RefToValueRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefToValue(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
