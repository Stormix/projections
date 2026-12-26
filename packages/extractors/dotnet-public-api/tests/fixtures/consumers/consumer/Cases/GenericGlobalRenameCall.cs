using Lib;

namespace Cases;

internal static class GenericGlobalRenameCall
{
    public static void Run()
    {
        global::Item value = new GenericGlobalRename<int>().Get();
        _ = value;
    }
}
