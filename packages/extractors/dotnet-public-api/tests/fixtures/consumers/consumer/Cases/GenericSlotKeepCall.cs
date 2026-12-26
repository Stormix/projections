using Lib;

namespace Cases;

internal static class GenericSlotKeepCall
{
    public static void Run()
    {
        string value = new GenericSlotKeep<string, int>().Get("text");
        _ = value;
        Func<string, string> f = new GenericSlotKeep<string, int>().Get;
        _ = f("text");
    }
}
