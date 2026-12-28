using Lib;

namespace Cases;

internal static class ScopedAddedCall
{
    public static void Run()
    {
        var local = 0;
        _ = ScopedAdded.Make(ref local).Length;
    }
}
