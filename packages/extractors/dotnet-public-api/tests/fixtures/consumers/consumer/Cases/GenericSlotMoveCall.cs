using Lib;

namespace Cases;

internal static class GenericSlotMoveCall
{
    public static void Run()
    {
        string value = new GenericSlotMove<string, int>().Get("text");
        _ = value;
    }
}
