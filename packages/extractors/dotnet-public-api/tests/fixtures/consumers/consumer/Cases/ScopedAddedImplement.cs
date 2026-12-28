using Lib;

namespace Cases;

internal static class ScopedAddedImplement
{
    private sealed class Implementation : IScopedAdded
    {
        public Span<int> Make(ref int x) => default;
    }

    public static void Run()
    {
        var local = 0;
        IScopedAdded implementation = new Implementation();
        _ = implementation.Make(ref local).Length;
    }
}
