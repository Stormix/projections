using Lib;

namespace Cases;

internal static class ScopedAddedOverride
{
    private sealed class Derived : ScopedAddedAbstract
    {
        public override Span<int> Make(ref int x) => default;
    }

    public static void Run()
    {
        var local = 0;
        ScopedAddedAbstract derived = new Derived();
        _ = derived.Make(ref local).Length;
    }
}
