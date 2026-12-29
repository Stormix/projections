using Lib;

namespace Cases;

internal static class RefSwapReadonly
{
    private static readonly int Target = 2;
    private static void Bind(ref RefSwap cell) { cell.F = ref Target; }

    public static void Run()
    {
        int x = 1;
        var cell = new RefSwap(ref x);
        Bind(ref cell);
        System.GC.KeepAlive(cell.F);
    }
}
