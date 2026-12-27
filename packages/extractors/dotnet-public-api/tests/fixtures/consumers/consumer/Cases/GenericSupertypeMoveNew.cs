using Lib;

namespace Cases;

internal static class GenericSupertypeMoveNew
{
    public static void Run()
    {
        _ = new GenericBaseMove<string, int>();
        _ = new GenericInterfaceMove<string, int>();
        _ = new GenericConstraintMove<string, Both>();
        _ = new GenericKeywordConstraintMove<string, string>();
    }

    /// <summary>Equatable to the first generic argument, as A requires of the second, and to itself, as B does.</summary>
    internal sealed class Both : IEquatable<string>, IEquatable<Both>
    {
        public bool Equals(string other) => other is null;

        public bool Equals(Both other) => other is null;
    }
}
