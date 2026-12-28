using Lib;

namespace Cases;

internal static class RefLikeDispose
{
    public static void Run()
    {
        var resource = new StackResource();
        resource.Dispose();
    }
}
