using Lib;

namespace Cases;

internal static class GenericSlotMoveNew
{
    public static void Run()
    {
        _ = new GenericSlotMove<string, int>();
        _ = new GenericSlotMoveProperty<string, int>();
        _ = new GenericScopeMove<int>();
    }
}
