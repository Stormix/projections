using Lib;

namespace Cases;

internal static class ValueToRefRead
{
    public static void Run()
    {
        int x = 1;
        var cell = new ValueToRef(ref x);
        System.GC.KeepAlive(cell.F);
    }
}
