using Lib;

namespace Cases;

internal static class GenericMethodRenameCall
{
    public static void Run()
    {
        _ = GenericMethodRename.M(1);
        _ = GenericMethodRename.M<string>("text");
        Func<int, int> f = GenericMethodRename.M;
        _ = f(1);
    }
}
