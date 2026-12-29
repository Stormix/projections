namespace GitHubNext.Projections.Extractor;

/// <summary>
/// How deep a scope glob's alternatives nest, as <see cref="ScopeGlob"/>'s parser reads it, counting only those that
/// write something: a group whose branches write nothing is left out of the runner's matcher's expression.
/// </summary>
internal sealed class ScopeGlobAlternates
{
    /// <summary>
    /// The deepest that alternatives which write something may nest: the runner's matcher writes each as two nested
    /// levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
    /// </summary>
    private const int MaxDepth = 124;

    /// <summary>
    /// Each open group of alternatives: the deepest group that writes something closed inside it, and whether anything
    /// does.
    /// </summary>
    private readonly List<(int Inner, bool Writes)> _open = [];

    /// <summary>
    /// Notes the parser's next <paramref name="character"/>: any but one that opens, closes or separates alternatives
    /// writes something in the innermost open group.
    /// </summary>
    internal void Read(string character)
    {
        if (_open.Count > 0 && character is not ("{" or "}" or ","))
        {
            _open[^1] = (_open[^1].Inner, true);
        }
    }

    /// <summary>Opens a group, at its <c>{</c>.</summary>
    internal void Open() => _open.Add((0, false));

    /// <summary>
    /// Closes the innermost group, at its <c>}</c>: one whose branches write something nests a level deeper than its
    /// deepest. False when it nests past <see cref="MaxDepth"/>, so the runner's matcher doesn't compile the glob.
    /// </summary>
    internal bool Close()
    {
        var (inner, writes) = _open[^1];
        _open.RemoveAt(_open.Count - 1);
        if (!writes)
        {
            return true;
        }

        if (inner >= MaxDepth)
        {
            return false;
        }

        if (_open.Count > 0)
        {
            _open[^1] = (Math.Max(_open[^1].Inner, inner + 1), true);
        }

        return true;
    }
}
