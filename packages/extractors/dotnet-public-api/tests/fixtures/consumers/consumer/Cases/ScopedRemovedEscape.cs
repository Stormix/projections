using Lib;

namespace Cases;

internal static class ScopedRemovedEscape
{
    // What Make returns can't capture x while it is `scoped`, so it may leave the method that passed a local.
    private static Span<int> Escape()
    {
        var local = 0;
        return ScopedRemoved.Make(ref local);
    }

    public static void Run() => _ = Escape().Length;
}
