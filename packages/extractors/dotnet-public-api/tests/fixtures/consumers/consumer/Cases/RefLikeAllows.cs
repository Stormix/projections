using Lib;

namespace Cases;

internal static class RefLikeAllows
{
    private static void Use<T>(T value) where T : allows ref struct { }

    public static void Run()
    {
        Use(new StackValue());
    }
}
