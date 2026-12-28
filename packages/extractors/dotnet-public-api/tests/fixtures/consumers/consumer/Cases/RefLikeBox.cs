using Lib;

namespace Cases;

internal static class RefLikeBox
{
    public static void Run()
    {
        object boxed = new StackValue();
        GC.KeepAlive(boxed);
    }
}
