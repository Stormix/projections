using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using GitHubNext.Projections.Extractor;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// The built-in's inputs, read once from the definition (<see cref="Read"/>) into what a composition is built from: the
/// only place that reads <c>inputs</c>, so each stage gets its part when it's created, never while it runs. The
/// default reads every C# file outside test projects.
/// </summary>
/// <param name="Include"><c>inputs.include</c>: the globs of the C# files to read; none reads every one.</param>
/// <param name="Exclude"><c>inputs.exclude</c>: the globs of the C# files to leave out, beside build output.</param>
/// <param name="IncludeTests"><c>inputs.includeTests</c>: whether AppHosts in test projects are read too.</param>
public sealed record AspireOptions(IReadOnlyList<string> Include, IReadOnlyList<string> Exclude, bool IncludeTests)
{
    /// <summary>The default: every C# file, outside test projects.</summary>
    public AspireOptions()
        : this([], [], false)
    {
    }

    /// <summary>
    /// The built-in's inputs, read from <paramref name="definition"/>, failing as the built-in does on an invalid one:
    /// each list is checked as its globs are compiled, in the order the hosts stage compiles them.
    /// </summary>
    /// <param name="definition">The projection's definition, holding its <c>inputs</c>.</param>
    /// <exception cref="ExtractorFailedException">An input isn't what it must be.</exception>
    public static AspireOptions Read(JsonObject definition)
    {
        ArgumentNullException.ThrowIfNull(definition);
        var inputs = definition["inputs"] as JsonObject ?? [];
        var include = Patterns(inputs, "include");
        var exclude = Patterns(inputs, "exclude");
        var includeTests = false;
        if (inputs[AspireAppModel.IncludeTestsInput] is { } tests)
        {
            if (tests is not JsonValue value || value.GetValueKind() is not (JsonValueKind.True or JsonValueKind.False))
            {
                throw global::GitHubNext.Projections.Extractor.Extractor.Fail(
                    "inputs.includeTests isn't a boolean: set it to true or false",
                    "inputs.includeTests must be a boolean");
            }

            includeTests = value.GetValue<bool>();
        }

        return new AspireOptions(include, exclude, includeTests);
    }

    /// <summary>The globs <c>inputs.&lt;name&gt;</c> lists, checked: an array of nonempty strings without NULs.</summary>
    private static List<string> Patterns(JsonObject inputs, string name)
    {
        var node = inputs[name];
        if (node is null)
        {
            return [];
        }

        var label = $"inputs.{name}";
        if (Strings(node, label) is { } error)
        {
            throw InvalidGlobs(name, error);
        }

        return [.. node.AsArray().Select(item => item!.GetValue<string>())];
    }

    /// <summary>Why <paramref name="node"/> isn't an array of nonempty strings without NULs, as the Rust SDK says it; none when it is one.</summary>
    private static string? Strings(JsonNode node, string label)
    {
        if (node is not JsonArray array)
        {
            return $"{label} must be an array";
        }

        foreach (var item in array)
        {
            if (item is not JsonValue value || value.GetValueKind() != JsonValueKind.String)
            {
                return $"{label} must be a nonempty string";
            }

            var text = value.GetValue<string>();
            if (text.Trim().Length == 0 || text.Contains('\0', StringComparison.Ordinal))
            {
                return $"{label} must be a nonempty string without NULs";
            }
        }

        return null;
    }

    /// <summary>The failure of <c>inputs.&lt;name&gt;</c> (<c>include</c> or <c>exclude</c>) that isn't a list of globs, for <paramref name="error"/>.</summary>
    internal static ExtractorFailedException InvalidGlobs(string name, string error) => global::GitHubNext.Projections.Extractor.Extractor.Fail(
        name == "include"
            ? "inputs.include isn't a list of globs: set it to globs of the C# files to read"
            : "inputs.exclude isn't a list of globs: set it to globs of the C# files to leave out",
        error);
}

/// <summary>
/// The globs the built-in's inputs are written in: <c>**/</c> any directories, <c>**</c> anything, <c>*</c> anything but a
/// <c>/</c>, <c>?</c> one character but a <c>/</c>; every other character is itself.
/// </summary>
internal static class Globs
{
    /// <summary>One character that isn't <c>/</c>: a code point, a surrogate pair's two halves together and never either alone.</summary>
    private const string OneCharacter = @"(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|[^/\uD800-\uDFFF])";

    public static Regex Compile(string pattern)
    {
        var source = new StringBuilder("^");
        var at = 0;
        while (at < pattern.Length)
        {
            var character = pattern[at];
            if (character == '*' && at + 1 < pattern.Length && pattern[at + 1] == '*')
            {
                at += 2;
                if (at < pattern.Length && pattern[at] == '/')
                {
                    at++;
                    source.Append("(?:.*/)?");
                }
                else
                {
                    source.Append(".*");
                }

                continue;
            }

            if (character == '*')
            {
                source.Append("[^/]*");
            }
            else if (character == '?')
            {
                source.Append(OneCharacter);
            }
            else if (char.IsHighSurrogate(character) && at + 1 < pattern.Length && char.IsLowSurrogate(pattern[at + 1]))
            {
                source.Append(Regex.Escape(pattern.Substring(at, 2)));
                at++;
            }
            else
            {
                source.Append(Regex.Escape(character.ToString()));
            }

            at++;
        }

        return new Regex(source.Append(@"\z").ToString(), RegexOptions.CultureInvariant);
    }
}
