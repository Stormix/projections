using Lib;

namespace Cases;

internal static class ValueToRefInitialize
{
    private static void Initialize()
    {
        ValueToRef item;
        item.F = 1;
    }

    public static void Run()
    {
        int x = 1;
        var cell = new ValueToRef(ref x);
        Initialize();
        System.GC.KeepAlive(cell.F);
    }
}
