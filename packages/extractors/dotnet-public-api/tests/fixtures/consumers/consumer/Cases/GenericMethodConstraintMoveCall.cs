using Lib;

namespace Cases;

internal static class GenericMethodConstraintMoveCall
{
    public static void Run() => GenericMethodConstraintMove.M<string, Text>();

    /// <summary>Equatable to the first generic argument, as A requires of the second, but not to itself, as B does.</summary>
    internal sealed class Text : IEquatable<string>
    {
        public bool Equals(string other) => other is null;
    }
}
