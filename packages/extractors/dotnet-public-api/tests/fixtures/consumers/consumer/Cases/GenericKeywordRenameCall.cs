using Lib;

namespace Cases;

internal static class GenericKeywordRenameCall
{
    public static void Run()
    {
        _ = GenericKeywordRename.M(1);
        _ = GenericKeywordRename.M<string>("text");
    }
}
