using Lib;

namespace Cases;

internal static class RefLikeUsing
{
    public static void Run()
    {
        using var resource = new StackResource();
    }
}
