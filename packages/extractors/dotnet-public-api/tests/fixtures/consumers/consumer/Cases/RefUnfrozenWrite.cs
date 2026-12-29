using Lib;

namespace Cases;

internal static class RefUnfrozenWrite
{
    public static void Run()
    {
        int x = 1;
        var cell = new RefUnfrozen(ref x);
        cell.F = 2;
        System.GC.KeepAlive(cell.F);
    }
}
