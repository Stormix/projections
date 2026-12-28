using Lib;

namespace Cases;

internal static class RefLikeArray
{
    public static void Run()
    {
        GC.KeepAlive(new StackValue[1]);
    }
}
