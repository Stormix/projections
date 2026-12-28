using Lib;

namespace Cases;

internal static class RefLikeLocal
{
    public static void Run()
    {
        StackValue value = new();
        GC.KeepAlive(value.F);
    }
}
