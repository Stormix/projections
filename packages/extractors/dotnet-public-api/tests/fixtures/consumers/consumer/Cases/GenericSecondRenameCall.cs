using Lib;

namespace Cases;

internal static class GenericSecondRenameCall
{
    public static void Run()
    {
        _ = GenericSecondRename.M<int, string>("text");
        Func<string, string> f = GenericSecondRename.M<int, string>;
        _ = f("text");
    }
}
