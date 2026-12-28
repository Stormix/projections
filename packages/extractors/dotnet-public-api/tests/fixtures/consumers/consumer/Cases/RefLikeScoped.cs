using Lib;

namespace Cases;

internal static class RefLikeScoped
{
    public static void Run()
    {
        static void Accept(scoped StackResource resource) { }
        Accept(new StackResource());
    }
}
