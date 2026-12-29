using System.Text;

namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>String literals: regular, verbatim, raw and interpolated, read to their constant value when they have one.</summary>
internal static class Strings
{
    /// <summary>
    /// Reads the string whose opening quote is at <paramref name="quote"/>: its constant value (<see langword="null"/>
    /// when interpolation holes make it computed), the index after it and the newlines it spans.
    /// </summary>
    public static (string? Value, int End, int Lines) Read(int[] chars, int quote, int interpolated, bool verbatim)
    {
        var quotes = 0;
        while (quote + quotes < chars.Length && chars[quote + quotes] == '"')
        {
            quotes++;
        }

        var lines = 0;
        var value = new StringBuilder();
        var holes = false;
        if (quotes >= 3 && !verbatim)
        {
            // A raw string: it ends at the same run of quotes; `{` runs as long as the `$` prefix open holes.
            var index = quote + quotes;
            while (index < chars.Length)
            {
                if (chars[index] == '"' && Run(chars, index, quotes, '"'))
                {
                    var text = RawText(value.ToString());
                    return (holes ? null : text, index + quotes, lines);
                }

                if (interpolated > 0 && chars[index] == '{' && Run(chars, index, interpolated, '{'))
                {
                    holes = true;
                }

                if (chars[index] == '\n')
                {
                    lines++;
                }

                value.Append(Characters.Text(chars[index]));
                index++;
            }

            return (null, chars.Length, lines);
        }

        if (quotes == 2 && !verbatim)
        {
            // `""`: the empty string.
            return ("", quote + 2, 0);
        }

        var at = quote + 1;
        var depth = 0;
        while (at < chars.Length)
        {
            var character = chars[at];
            if (character == '\n')
            {
                lines++;
                if (!verbatim && depth == 0)
                {
                    // An unterminated regular string ends at its line.
                    return (null, at, lines - 1);
                }
            }

            if (depth > 0)
            {
                if (character == '{')
                {
                    depth++;
                }
                else if (character == '}')
                {
                    depth--;
                }
                else if (character == '"')
                {
                    // A string inside a hole.
                    var (_, end, nested) = Read(chars, at, 0, false);
                    lines += nested;
                    at = end;
                    continue;
                }

                at++;
                continue;
            }

            if (interpolated > 0 && character == '{')
            {
                if (at + 1 < chars.Length && chars[at + 1] == '{')
                {
                    value.Append('{');
                    at += 2;
                    continue;
                }

                holes = true;
                depth = 1;
                at++;
                continue;
            }

            if (interpolated > 0 && character == '}' && at + 1 < chars.Length && chars[at + 1] == '}')
            {
                value.Append('}');
                at += 2;
                continue;
            }

            if (verbatim)
            {
                if (character == '"')
                {
                    if (at + 1 < chars.Length && chars[at + 1] == '"')
                    {
                        value.Append('"');
                        at += 2;
                        continue;
                    }

                    return (holes ? null : value.ToString(), at + 1, lines);
                }
            }
            else
            {
                if (character == '\\')
                {
                    var (escaped, end) = Escape(chars, at + 1);
                    if (escaped is { } known)
                    {
                        value.Append(Characters.Text(known));
                    }
                    else
                    {
                        // An escape that names no character makes the string no constant this reader can trust.
                        holes = true;
                    }

                    at = end;
                    continue;
                }

                if (character == '"')
                {
                    return (holes ? null : value.ToString(), at + 1, lines);
                }
            }

            value.Append(Characters.Text(character));
            at++;
        }

        return (null, chars.Length, lines);
    }

    /// <summary>Whether <paramref name="count"/> of <paramref name="character"/> start at <paramref name="index"/>.</summary>
    private static bool Run(int[] chars, int index, int count, char character)
    {
        for (var offset = 0; offset < count; offset++)
        {
            if (index + offset >= chars.Length || chars[index + offset] != character)
            {
                return false;
            }
        }

        return true;
    }

    /// <summary>A multi-line raw string's content without its first and last lines' layout.</summary>
    private static string RawText(string value)
    {
        if (!value.Contains('\n', StringComparison.Ordinal))
        {
            return value;
        }

        var lines = value.Split('\n');
        var last = lines[^1];
        // The closing line's indentation, in UTF-8 bytes, which each line loses: a line whose cut would fall inside a
        // character is left empty.
        var indent = Encoding.UTF8.GetByteCount(last) - Encoding.UTF8.GetByteCount(last.TrimStart());
        return string.Join("\n", lines[1..^1].Select(line => WithoutIndent(line, indent)));
    }

    /// <summary><paramref name="line"/> without its first <paramref name="indent"/> UTF-8 bytes, or empty when that cuts a character.</summary>
    private static string WithoutIndent(string line, int indent)
    {
        var bytes = Encoding.UTF8.GetBytes(line);
        var cut = Math.Min(indent, bytes.Length);
        if (cut < bytes.Length && (bytes[cut] & 0xC0) == 0x80)
        {
            return "";
        }

        return Encoding.UTF8.GetString(bytes, cut, bytes.Length - cut);
    }

    /// <summary>
    /// The character the escape sequence after a <c>\</c> at <paramref name="at"/> stands for, and the index after it:
    /// C#'s simple escapes, <c>\x</c> with one to four hex digits, <c>\u</c> with four and <c>\U</c> with eight.
    /// <see langword="null"/> for one that names no character.
    /// </summary>
    private static (int? Character, int End) Escape(int[] chars, int at)
    {
        if (at >= chars.Length)
        {
            return (null, at);
        }

        var kind = chars[at];
        return kind switch
        {
            'x' => Hex(chars, at, 4, exact: false),
            'u' => Hex(chars, at, 4, exact: true),
            'U' => Hex(chars, at, 8, exact: true),
            _ => (Simple(kind), at + 1),
        };
    }

    /// <summary>The character of a simple escape's letter (<c>n</c> is a newline); any other stands for itself.</summary>
    private static int Simple(int kind) => kind switch
    {
        'n' => '\n',
        't' => '\t',
        'r' => '\r',
        '0' => '\0',
        'a' => '\u0007',
        'b' => '\u0008',
        'f' => '\u000c',
        'v' => '\u000b',
        'e' => '\u001b',
        _ => kind,
    };

    /// <summary>The character of up to <paramref name="most"/> hex digits after <paramref name="at"/> (exactly that many when <paramref name="exact"/>).</summary>
    private static (int? Character, int End) Hex(int[] chars, int at, int most, bool exact)
    {
        var digits = 0;
        while (digits < most && at + 1 + digits < chars.Length && Characters.IsAsciiHexDigit(chars[at + 1 + digits]))
        {
            digits++;
        }

        var valid = digits > 0 && (!exact || digits == most);
        int? character = null;
        if (valid)
        {
            var value = 0L;
            for (var offset = 0; offset < digits; offset++)
            {
                value = (value * 16) + Convert.ToInt32(Characters.Text(chars[at + 1 + offset]), 16);
            }

            // A Unicode scalar value: not a surrogate, and not past the last code point.
            if (value <= 0x10FFFF && value is < 0xD800 or > 0xDFFF)
            {
                character = (int)value;
            }
        }

        return (character, at + 1 + digits);
    }
}
