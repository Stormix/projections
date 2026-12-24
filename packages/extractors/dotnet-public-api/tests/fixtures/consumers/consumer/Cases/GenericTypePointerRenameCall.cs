using Lib;

namespace Cases;

internal static class GenericTypePointerRenameCall
{
    private static void Target(int p) { }

    public static void Run()
    {
        unsafe
        {
            new GenericTypePointerRename<int>().M(&Target);
        }
    }
}
