using Lib;

namespace Cases;

internal static class GenericSlotMovePropertyRead
{
    public static void Run()
    {
        string value = new GenericSlotMoveProperty<string, int>().Value;
        _ = value;
    }
}
