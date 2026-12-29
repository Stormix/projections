using Lib;

namespace Cases;

internal static class RefRelaxedBind
{
    private static readonly int Target = 2;
    private static void Bind(ref RefRelaxed cell) { cell.F = ref Target; }

    public static void Run()
    {
        int x = 1;
        var cell = new RefRelaxed(ref x);
        Bind(ref cell);
        System.GC.KeepAlive(cell.F);
    }
}
