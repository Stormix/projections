using Lib;

namespace Cases;

internal static class RefLikeHeap
{
    private sealed class Holder { public StackValue Value; }

    public static void Run()
    {
        GC.KeepAlive(new Holder());
    }
}
