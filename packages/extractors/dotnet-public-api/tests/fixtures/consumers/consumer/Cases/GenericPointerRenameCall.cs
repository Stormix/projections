using Lib;

namespace Cases;

internal static class GenericPointerRenameCall
{
    private static void Target(int p) { }

    public static void Run()
    {
        unsafe
        {
            GenericPointerRename.M<int>(&Target);
        }
    }
}
