using Lib;

namespace Cases;

internal static class GenericScopeMoveCall
{
    public static void Run()
    {
        int value = new GenericScopeMove<int>().Read<string>();
        _ = value;
    }
}
