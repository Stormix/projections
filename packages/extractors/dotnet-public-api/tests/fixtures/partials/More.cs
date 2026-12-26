using System.Text.RegularExpressions;

namespace Partials;

public partial class Widget
{
    public int Second { get; set; }

    public partial class Inner { public void B() { } }
}

/// <summary>Declared here and in the source the regular expression generator writes.</summary>
public static partial class Patterns
{
    [GeneratedRegex("a+b")]
    public static partial Regex Ab();
}

public sealed record Point(int X, int Y)
{
    public int Sum => X + Y;
}

public record struct Pair<T>(T Left, T Right) where T : notnull;
