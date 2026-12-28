using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace GitHubNext.Projections.Extractor;

public sealed partial class Request
{
    private readonly List<Diagnostic> _warnings = [];

    /// <summary>The warnings <see cref="Warn"/> reported, at most <see cref="Contract.MaxWarnings"/>.</summary>
    [JsonIgnore]
    public IReadOnlyList<Diagnostic> Warnings => _warnings;

    /// <summary>
    /// Reports <paramref name="warning"/> about the examined revision without failing: the extraction is written with it
    /// among its <c>warnings</c>, which the runner records with the saved extraction's limitations; it is also written to
    /// stderr. At most <see cref="Contract.MaxWarnings"/> are kept.
    /// </summary>
    public void Warn(Diagnostic warning)
    {
        ArgumentNullException.ThrowIfNull(warning);
        var checkedWarning = warning.Checked("A warning");
        Console.Error.WriteLine($"warning: {checkedWarning}");
        if (_warnings.Count < Contract.MaxWarnings)
        {
            _warnings.Add(checkedWarning);
        }
    }

    /// <summary>
    /// <paramref name="extraction"/> ready to write: its entities and relationships in order of ID (UTF-16 code units,
    /// the Engine's order), each checked for its basic shape (an ID, unique across both; an entity's kind and label; a
    /// relationship's kind, from and to), and what the extractor found of its subject: when none of the anchors it
    /// checked exists, or the extraction reports <c>presence</c> as <c>absent</c> itself, the anchors it lacks added to
    /// <c>missingInputs</c> (once one exists, those checked beside it aren't missing), and, when it checked any and the
    /// extraction doesn't report <c>presence</c> itself, <c>presence</c> (<c>absent</c> when none exists, which fails if
    /// there are items, else <c>present</c>). The runner checks the rest.
    /// </summary>
    public Extraction Finish(Extraction extraction)
    {
        ArgumentNullException.ThrowIfNull(extraction);
        Normalization.Normalize(extraction);
        if (_missing.Count > 0 && (!_found || extraction.Presence == Presence.Absent))
        {
            extraction.MissingInputs = [.. new SortedSet<string>(extraction.MissingInputs ?? [], ByteOrder.Instance).Union(_missing).Order(ByteOrder.Instance)];
        }

        if (_checked && extraction.Presence is null)
        {
            if (!_found && (extraction.Entities.Count > 0 || extraction.Relationships.Count > 0))
            {
                throw new InvalidOperationException(Messages.Say(Messages.SubjectAbsentWithItems, ("missing", string.Join(", ", _missing))));
            }

            extraction.Presence = _found ? Presence.Present : Presence.Absent;
        }

        return extraction;
    }

    /// <summary>
    /// Writes <paramref name="extraction"/> to <paramref name="output"/> as the protocol's JSON, with the warnings
    /// <see cref="Warn"/> reported beside it (the runner takes them off before reading it). Call <see cref="Finish"/>
    /// first; the entry point does both. It is the extraction's writer: in its items' data and its metadata, a number
    /// past JavaScript's safe-integer range (a <c>long</c>, <c>ulong</c>, <c>Int128</c>, <c>BigInteger</c>, an
    /// integer-valued <c>double</c>, or a JSON number) is an exact number, <c>{"exactNumber": "&lt;text&gt;"}</c>, and
    /// a real object that looks like one is escaped with <c>~</c> ("Exact numbers" in the extractions contract). The
    /// extraction is left as it was, so writing it again writes the same.
    /// </summary>
    public void Write(Extraction extraction, Stream output)
    {
        ArgumentNullException.ThrowIfNull(extraction);
        var document = ExactNumbers.Document(extraction, Words.Unescaped);
        if (_warnings.Count > 0)
        {
            document["warnings"] = JsonSerializer.SerializeToNode(_warnings, Words.Unescaped);
        }

        WriteJson(document, output);
    }

    /// <summary>
    /// The failure report for <paramref name="failure"/>, with the warnings reported so far:
    /// <c>{"protocolVersion": 0, "failure": {"summary", "first"}, "warnings"}</c>.
    /// </summary>
    public JsonObject FailureReport(ExtractorFailedException failure) => Report(failure, _warnings);

    /// <summary>The failure report for <paramref name="failure"/> and <paramref name="warnings"/>.</summary>
    internal static JsonObject Report(ExtractorFailedException failure, IReadOnlyList<Diagnostic> warnings)
    {
        ArgumentNullException.ThrowIfNull(failure);
        var reported = new JsonObject { ["summary"] = failure.Summary };
        if (failure.First is { } first)
        {
            reported["first"] = JsonSerializer.SerializeToNode(first, Words.Unescaped);
        }

        var report = new JsonObject
        {
            ["protocolVersion"] = Contract.ProtocolVersion,
            ["failure"] = reported,
        };
        if (warnings.Count > 0)
        {
            report["warnings"] = JsonSerializer.SerializeToNode(warnings, Words.Unescaped);
        }

        return report;
    }

    internal static void WriteJson(JsonNode document, Stream output)
    {
        using var writer = new Utf8JsonWriter(output, new JsonWriterOptions { Encoder = Words.Unescaped.Encoder });
        document.WriteTo(writer);
        writer.Flush();
    }

    /// <summary>A number in a message, as JSON writes it.</summary>
    internal static string Number(long value) => value.ToString(CultureInfo.InvariantCulture);
}
