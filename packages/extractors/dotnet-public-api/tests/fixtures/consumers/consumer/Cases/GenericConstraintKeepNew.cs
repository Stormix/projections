using Lib;

namespace Cases;

internal static class GenericConstraintKeepNew
{
    public static void Run() => _ = new GenericConstraintKeep<int>();
}
