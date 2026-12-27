using Lib;

namespace Cases;

internal static class GenericKeywordConstraintMoveNew
{
    public static void Run() => _ = new GenericKeywordConstraintMove<string, int>();
}
