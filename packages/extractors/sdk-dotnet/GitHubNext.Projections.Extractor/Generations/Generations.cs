using System.Security;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// Earlier generated values, by a generated declaration's path and a <see cref="Basis"/>: the snapshot of the
/// generation store a request names. Reusing a stored value for an equal basis keeps an extraction's text
/// byte-identical while what it was generated from is unchanged.
/// </summary>
public sealed class Generations
{
    private readonly Dictionary<(string Path, string Digest), string> _values;

    private Generations(Dictionary<(string Path, string Digest), string> values) => _values = values;

    /// <summary>How many values the snapshot holds.</summary>
    public int Count => _values.Count;

    /// <summary>
    /// The snapshot <paramref name="request"/> names (<c>generations.file</c>, JSON Lines of
    /// <c>{"path", "basis", "value"}</c>), or an empty one: the first run, <c>--regenerate</c>, or a runner that keeps
    /// no store. It never fails a run over the store: an unreadable snapshot is empty, and a damaged line is skipped,
    /// so its value is generated again.
    /// </summary>
    public static Generations Read(Request request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var values = new Dictionary<(string Path, string Digest), string>();
        var file = request.Generations?.File;
        if (string.IsNullOrEmpty(file))
        {
            return new(values);
        }

        foreach (var line in ReadLines(file))
        {
            if (!string.IsNullOrWhiteSpace(line) && Entry(line) is { } entry)
            {
                values[(entry.Path, entry.Digest)] = entry.Value;
            }
        }

        return new(values);
    }

    /// <summary>
    /// Whether the snapshot holds a value for a declaration's <paramref name="path"/> (its pattern, <c>*</c> segments
    /// and all) and <paramref name="basis"/>, and that value, which may be JSON null.
    /// </summary>
    public bool TryGet(string path, IReadOnlyDictionary<string, string> basis, out JsonNode? value)
    {
        ArgumentNullException.ThrowIfNull(path);
        if (_values.TryGetValue((path, Basis.Digest(basis)), out var stored))
        {
            // As the extractor wrote it: the store holds what Request.Write wrote ("Reserved forms").
            value = ExactNumbers.Decoded(JsonNode.Parse(stored));
            return true;
        }

        value = null;
        return false;
    }

    /// <summary>
    /// The stored value for a declaration's <paramref name="path"/> (its pattern, <c>*</c> segments and all) and
    /// <paramref name="basis"/>, or null when there is none.
    /// </summary>
    public JsonNode? Get(string path, IReadOnlyDictionary<string, string> basis) =>
        TryGet(path, basis, out var value) ? value : null;

    /// <summary>The stored value for <paramref name="path"/> and <paramref name="basis"/> when there is one; otherwise
    /// <paramref name="produce"/>'s, generated now.</summary>
    public JsonNode? Generate(string path, IReadOnlyDictionary<string, string> basis, Func<JsonNode?> produce)
    {
        ArgumentNullException.ThrowIfNull(produce);
        return TryGet(path, basis, out var value) ? value : produce();
    }

    /// <summary>The stored value for <paramref name="path"/> and <paramref name="basis"/> when there is one; otherwise
    /// <paramref name="produce"/>'s, generated now.</summary>
    public async Task<JsonNode?> GenerateAsync(string path, IReadOnlyDictionary<string, string> basis, Func<Task<JsonNode?>> produce)
    {
        ArgumentNullException.ThrowIfNull(produce);
        return TryGet(path, basis, out var value) ? value : await produce().ConfigureAwait(false);
    }

    private static string[] ReadLines(string file)
    {
        try
        {
            using var reader = new StreamReader(new MemoryStream(SharedFile.ReadAllBytes(file)));
            return reader.ReadToEnd().Split('\n');
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or NotSupportedException or SecurityException)
        {
            return [];
        }
    }

    /// <summary>A line's path, basis digest and value as JSON text, or null when it isn't an entry.</summary>
    private static (string Path, string Digest, string Value)? Entry(string line)
    {
        try
        {
            using var document = JsonDocument.Parse(line);
            if (document.RootElement.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            // As JavaScript reads JSON, the last of two members with one name wins.
            JsonElement? path = null, digest = null, value = null;
            foreach (var member in document.RootElement.EnumerateObject())
            {
                switch (member.Name)
                {
                    case "path":
                        path = member.Value;
                        break;
                    case "basis":
                        digest = member.Value;
                        break;
                    case "value":
                        value = member.Value;
                        break;
                    default:
                        break;
                }
            }

            if (path is not { ValueKind: JsonValueKind.String } || digest is not { ValueKind: JsonValueKind.String } || value is null)
            {
                return null;
            }

            return (path.Value.GetString()!, digest.Value.GetString()!, value.Value.GetRawText());
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException)
        {
            // A damaged line, or a string JSON can hold but .NET can't, such as a lone surrogate's escape.
            return null;
        }
    }
}
