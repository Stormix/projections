using Lib;

namespace Cases;

internal static class RefFrozenWrite
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefFrozen(ref x);
        cell.F = 2;
        System.GC.KeepAlive(cell.F);
    }
}
