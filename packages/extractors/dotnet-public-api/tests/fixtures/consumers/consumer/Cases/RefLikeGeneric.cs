using Lib;

namespace Cases;

internal static class RefLikeGeneric
{
    public static void Run()
    {
        GC.KeepAlive(new List<StackValue>());
    }
}
