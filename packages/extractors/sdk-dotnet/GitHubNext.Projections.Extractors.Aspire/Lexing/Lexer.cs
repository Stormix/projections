namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>A file's tokens, and the conditions its lines are read under.</summary>
internal sealed record Lexed(List<Token> Tokens, Conditions Conditions);

/// <summary>
/// The conditions of the branches enclosing each line that the known symbols don't decide, from the line of each
/// directive that changes them, and those branches.
/// </summary>
internal sealed class Conditions(List<(int From, Region Region)> regions, SortedDictionary<int, int> exhaustive)
{
    public Conditions()
        : this([], [])
    {
    }

    private Region? At(int line)
    {
        // The last region starting at or before the line.
        var low = 0;
        var high = regions.Count;
        while (low < high)
        {
            var middle = (low + high) / 2;
            if (regions[middle].From <= line)
            {
                low = middle + 1;
            }
            else
            {
                high = middle;
            }
        }

        return low == 0 ? null : regions[low - 1].Region;
    }

    /// <summary>The conditions <paramref name="line"/> is read under, outermost first; none when it is unconditional.</summary>
    public IReadOnlyList<string> Clauses(int line) => At(line)?.Clauses ?? [];

    /// <summary>The own tests of the undecided branches enclosing <paramref name="line"/>, outermost first.</summary>
    public IReadOnlyList<string> Tests(int line) => At(line)?.Tests ?? [];

    /// <summary>The undecided branches enclosing <paramref name="line"/>, outermost first: each <c>#if</c> group's ID and the branch's index in it.</summary>
    public IReadOnlyList<(int Group, int Branch)> Branches(int line) => At(line)?.Branches ?? [];

    /// <summary>
    /// Whether one of a group's undecided branches is certain to be read (it has an <c>#else</c>), and every one that may
    /// be is among the <paramref name="visited"/> many read.
    /// </summary>
    public bool Exhaustive(int group, int visited) => exhaustive.TryGetValue(group, out var feasible) && feasible <= visited;
}

/// <summary>The conditions, tests and undecided branches from one directive to the next.</summary>
internal sealed record Region(List<string> Clauses, List<string> Tests, List<(int Group, int Branch)> Branches)
{
    public bool Equals(Region? other) =>
        other is not null && Clauses.SequenceEqual(other.Clauses) && Tests.SequenceEqual(other.Tests) && Branches.SequenceEqual(other.Branches);

    public override int GetHashCode() => Clauses.Count;
}

/// <summary>
/// A tolerant C# lexer: enough of the language to read an AppHost's fluent calls. Comments, preprocessor lines and
/// <c>#:</c> file-based app directives are skipped, and so is a conditional branch (<c>#if</c>, <c>#elif</c>,
/// <c>#else</c>) the known symbols rule out; the lines of one they don't decide are kept with its condition. Strings keep
/// their text when it is a constant (regular, verbatim, raw, or interpolated without holes); anything else is an
/// identifier, a number or punctuation. It never fails: an unterminated string or comment ends at the end of the file.
/// </summary>
internal static class Lexer
{
    /// <summary>A file's tokens, reading every branch of its conditional directives.</summary>
    public static List<Token> Lex(string source) => Lex(source, new Symbols()).Tokens;

    /// <summary>A file's tokens, without the conditional branches <paramref name="symbols"/> rule out.</summary>
    public static Lexed Lex(string source, Symbols symbols)
    {
        var preprocessor = new Preprocessor(symbols);
        var regions = new List<(int From, Region Region)>();
        var chars = Characters.Of(source);
        var tokens = new List<Token>();
        var index = 0;
        var line = 1;
        // Whether only whitespace precedes `index` on its line, where `#` starts a directive.
        var lineStart = true;
        while (index < chars.Length)
        {
            var character = chars[index];
            if (character == '\n')
            {
                line++;
                index++;
                lineStart = true;
                continue;
            }

            if (Characters.IsWhitespace(character))
            {
                index++;
                continue;
            }

            if (character == '#' && lineStart)
            {
                var end = Words.LineEnd(chars, index);
                preprocessor.Directive(Characters.Text(chars, index, end));
                index = end;
                var region = new Region(preprocessor.Clauses(), preprocessor.Tests(), preprocessor.Branches());
                if (regions.Count == 0 || regions[^1].Region != region)
                {
                    regions.Add((line, region));
                }

                // A branch that isn't read: its lines up to the next directive are skipped unread, as the compiler does.
                while (!preprocessor.Live() && index < chars.Length)
                {
                    var next = index + 1;
                    var start = next;
                    while (start < chars.Length && chars[start] is ' ' or '\t' or '\r')
                    {
                        start++;
                    }

                    if (start < chars.Length && chars[start] == '#')
                    {
                        break;
                    }

                    line++;
                    index = Words.LineEnd(chars, Math.Min(next, chars.Length));
                }

                continue;
            }

            lineStart = false;
            if (Words.Comment(chars, index) is { } comment)
            {
                index = comment.End;
                line += comment.Lines;
                continue;
            }

            var startAt = index;
            var startLine = line;
            if (Words.StringPrefix(chars, index) is { } prefix)
            {
                var (value, end, lines) = Strings.Read(chars, prefix.Quote, prefix.Interpolated, prefix.Verbatim);
                line += lines;
                index = end;
                tokens.Add(new Token(TokenKind.Str, Characters.Text(chars, startAt, end), startLine, value));
            }
            else
            {
                var (kind, text, end) = Words.Word(chars, index);
                index = end;
                tokens.Add(new Token(kind, text, startLine));
            }
        }

        return new Lexed(tokens, new Conditions(regions, preprocessor.Exhaustive));
    }
}
