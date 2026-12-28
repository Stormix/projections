using System.Globalization;
using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Text.RegularExpressions;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// The writer for numbers past JavaScript's safe-integer range and the objects that look like the form it writes them
/// in ("Exact numbers" and "Reserved forms" in the extractions contract), and the reader that reads them back.
/// </summary>
internal static partial class ExactNumbers
{
    /// <summary>The reserved name of an exact number.</summary>
    private const string ExactNumber = "exactNumber";

    /// <summary>The largest integer JavaScript holds exactly, <c>Number.MAX_SAFE_INTEGER</c>.</summary>
    private static readonly BigInteger SafeInteger = (BigInteger.One << 53) - 1;

    // `\z`, not `$`, which also matches before a final newline.
    [GeneratedRegex(@"^-?[0-9]+\z")]
    private static partial Regex IntegerText();

    /// <summary>An integer's text as an exact number writes it.</summary>
    [GeneratedRegex(@"^-?(0|[1-9][0-9]*)\z")]
    private static partial Regex CanonicalInteger();

    /// <summary>A double's text as an exact number writes it.</summary>
    [GeneratedRegex(@"^-?[1-9](\.[0-9]*[1-9])?e[+-](0|[1-9][0-9]*)\z")]
    private static partial Regex ExponentText();

    /// <summary>
    /// The options the SDK serializes a record with (<see cref="DomainData.Of"/>): System.Text.Json's own, except that an
    /// integer-valued <c>double</c> or <c>float</c> past the safe range is written in exponent form, so
    /// <see cref="Write"/> reads it as the double it is. System.Text.Json writes a double below 1e17 without an exponent
    /// (<c>1e16</c> as <c>10000000000000000</c>), which its text alone would read as an integer. Every other number is
    /// written as System.Text.Json writes it.
    /// </summary>
    internal static JsonSerializerOptions Records { get; } = new() { Converters = { new RecordDouble(), new RecordSingle() } };

    private sealed class RecordDouble : JsonConverter<double>
    {
        public override double Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) => reader.GetDouble();

        public override void Write(Utf8JsonWriter writer, double value, JsonSerializerOptions options)
        {
            if (Double(value) is { } text)
            {
                writer.WriteRawValue(text);
            }
            else
            {
                writer.WriteNumberValue(value);
            }
        }
    }

    private sealed class RecordSingle : JsonConverter<float>
    {
        public override float Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) => reader.GetSingle();

        public override void Write(Utf8JsonWriter writer, float value, JsonSerializerOptions options)
        {
            if (Double(value) is { } text)
            {
                writer.WriteRawValue(text);
            }
            else
            {
                writer.WriteNumberValue(value);
            }
        }
    }

    /// <summary>
    /// A double's text an exact number held that no <c>double</c> writes (<c>1e+400</c>, or more digits than a double
    /// has), as <see cref="Decoded"/> gives it: serialized, it is that number, and <see cref="Write"/> writes its text
    /// back unchanged.
    /// </summary>
    internal sealed record HeldNumber(string Text);

    private sealed class HeldNumberConverter : JsonConverter<HeldNumber>
    {
        public override HeldNumber Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
            throw new NotSupportedException("A held number is only written");

        public override void Write(Utf8JsonWriter writer, HeldNumber value, JsonSerializerOptions options) => writer.WriteRawValue(value.Text);
    }

    private static readonly JsonTypeInfo<HeldNumber> HeldNumberInfo =
        JsonMetadataServices.CreateValueInfo<HeldNumber>(JsonSerializerOptions.Default, new HeldNumberConverter());

    /// <summary>
    /// Writes <paramref name="extraction"/>'s free-form data as the Engine holds it: in its items' data and its
    /// metadata, each one-key object whose key is <c>exactNumber</c> after any <c>~</c> escaped with one more
    /// <c>~</c>, whatever its value, then each number past JavaScript's safe-integer range (a <c>long</c>,
    /// <c>ulong</c>, <c>Int128</c>, <c>BigInteger</c>, an integer-valued <c>double</c>, or a JSON number by its text) as
    /// an exact number, <c>{"exactNumber": "&lt;text&gt;"}</c>. Each item's data and the metadata are replaced, never
    /// changed in place.
    /// </summary>
    public static void Write(Extraction extraction)
    {
        foreach (var entity in extraction.Entities)
        {
            entity.Data = Fields(entity.Data);
        }

        foreach (var relationship in extraction.Relationships)
        {
            relationship.Data = Fields(relationship.Data);
        }

        extraction.Metadata = Fields(extraction.Metadata);
    }

    /// <summary>
    /// <paramref name="extraction"/> as the protocol's JSON, serialized with <paramref name="options"/> after its
    /// free-form data is written (<see cref="Write"/>). The extraction itself is left as it was, so writing it again
    /// writes the same, never escaping the exact numbers the first write made.
    /// </summary>
    public static JsonObject Document(Extraction extraction, JsonSerializerOptions options)
    {
        var entities = extraction.Entities.Select(entity => entity.Data).ToList();
        var relationships = extraction.Relationships.Select(relationship => relationship.Data).ToList();
        var metadata = extraction.Metadata;
        Write(extraction);
        try
        {
            return JsonSerializer.SerializeToNode(extraction, options)!.AsObject();
        }
        finally
        {
            for (var index = 0; index < entities.Count; index++)
            {
                extraction.Entities[index].Data = entities[index];
            }

            for (var index = 0; index < relationships.Count; index++)
            {
                extraction.Relationships[index].Data = relationships[index];
            }

            extraction.Metadata = metadata;
        }
    }

    /// <summary>
    /// <paramref name="value"/> as an extractor holds it, read back from what a writer wrote (a generated value the
    /// generation store replays): each exact number as a JSON number of its text, or a <see cref="HeldNumber"/> for a
    /// double's text no <c>double</c> writes, which <see cref="Write"/> writes back as it was, and each escaped key with
    /// one <c>~</c> less. An <c>exactNumber</c> object whose text isn't canonical (<c>"n/a"</c>, <c>"007"</c>,
    /// <c>"1E+20"</c>) holds no number: it is an ordinary object.
    /// </summary>
    public static JsonNode? Decoded(JsonNode? value) => value switch
    {
        JsonArray items => new JsonArray([.. items.Select(Decoded)]),
        JsonObject fields when Exact(fields) is { } text && CanonicalInteger().IsMatch(text) => JsonNode.Parse(text),
        JsonObject fields when Exact(fields) is { } text && ExponentText().IsMatch(text) => Held(text) ? JsonValue.Create(new HeldNumber(text), HeldNumberInfo) : JsonNode.Parse(text),
        JsonObject fields => Plain(fields),
        _ => value?.DeepClone(),
    };

    /// <summary>Whether no <c>double</c> writes <paramref name="text"/>, a double's text in exponent form.</summary>
    private static bool Held(string text)
    {
        var number = double.Parse(text, CultureInfo.InvariantCulture);
        return !double.IsFinite(number) || Exponential(number) != text;
    }

    private static JsonObject Plain(JsonObject fields)
    {
        var plain = new JsonObject();
        foreach (var (key, item) in fields)
        {
            var written = fields.Count == 1 && key.StartsWith('~') && Collides(key) ? key[1..] : key;
            plain[written] = Decoded(item);
        }

        return plain;
    }

    /// <summary>The text an exact number holds, or null for any other object.</summary>
    private static string? Exact(JsonObject fields) =>
        fields.Count == 1 && fields[ExactNumber] is JsonValue text && text.GetValueKind() == JsonValueKind.String ? text.GetValue<string>() : null;

    private static bool Collides(string key) => key.TrimStart('~') == ExactNumber;

    /// <summary>The canonical text of an integer past the safe range, or null for one within it.</summary>
    private static string? Integer(BigInteger integer) =>
        BigInteger.Abs(integer) > SafeInteger ? integer.ToString(CultureInfo.InvariantCulture) : null;

    /// <summary>
    /// The canonical text of an integer-valued double past the safe range, in exponent form as ECMAScript's
    /// <c>toExponential()</c> writes it (<c>1e+308</c>, <c>9.223372036854776e+18</c>), or null for any other double.
    /// </summary>
    private static string? Double(double number) =>
        !double.IsFinite(number) || Math.Truncate(number) != number || Math.Abs(number) <= (double)SafeInteger ? null : Exponential(number);

    /// <summary>A finite, nonzero double in exponent form, as ECMAScript's <c>toExponential()</c> writes it.</summary>
    private static string Exponential(double number)
    {
        // The shortest round-trip digits, as "R" gives them, laid out with one before the point and a signed exponent.
        var shortest = number.ToString("R", CultureInfo.InvariantCulture);
        var negative = shortest.StartsWith('-');
        var (mantissa, exponent) = shortest.TrimStart('-').Split('E') is [var digits, var power]
            ? (digits, int.Parse(power, CultureInfo.InvariantCulture))
            : (shortest.TrimStart('-'), 0);
        var point = mantissa.IndexOf('.');
        var whole = point < 0 ? mantissa : mantissa[..point];
        var all = whole + (point < 0 ? string.Empty : mantissa[(point + 1)..]);
        var places = all.TrimStart('0');
        var power10 = exponent + whole.Length - 1 - (all.Length - places.Length);
        places = places.TrimEnd('0');
        var written = places.Length > 1 ? $"{places[0]}.{places[1..]}" : places;
        return $"{(negative ? "-" : string.Empty)}{written}e{(power10 >= 0 ? "+" : "-")}{Math.Abs(power10)}";
    }

    /// <summary>
    /// The canonical text of a JSON number past the safe range, read by its grammar (digits are an integer's, anything
    /// else a double's) and written from the value it parses to, however it was spelled
    /// (<c>9.2233720368547758e+18</c> as <c>9.223372036854776e+18</c>), or, past a double's range, its own digits in
    /// exponent form (<c>1E400</c> as <c>1e+400</c>); null for one within the safe range.
    /// </summary>
    private static string? Text(string text)
    {
        if (IntegerText().IsMatch(text))
        {
            return Integer(BigInteger.Parse(text, CultureInfo.InvariantCulture));
        }

        var number = double.Parse(text, CultureInfo.InvariantCulture);
        return double.IsInfinity(number) ? ExponentForm(text) : Double(number);
    }

    /// <summary>
    /// A JSON number's text in exponent form as ECMAScript's <c>toExponential()</c> writes a double: its significant
    /// digits, one before the point, and a signed exponent (<c>10E399</c> as <c>1e+400</c>); null for zero or an exponent
    /// no <c>int</c> holds.
    /// </summary>
    private static string? ExponentForm(string text)
    {
        var negative = text.StartsWith('-');
        var unsigned = negative ? text[1..] : text;
        var at = unsigned.IndexOfAny(['e', 'E']);
        var power = 0;
        if (at >= 0 && !int.TryParse(unsigned[(at + 1)..], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out power))
        {
            return null;
        }

        var mantissa = at >= 0 ? unsigned[..at] : unsigned;
        var point = mantissa.IndexOf('.');
        var whole = point < 0 ? mantissa : mantissa[..point];
        var digits = whole + (point < 0 ? string.Empty : mantissa[(point + 1)..]);
        var significant = digits.TrimStart('0');
        if (significant.Length == 0)
        {
            return null;
        }

        power += whole.Length - 1 - (digits.Length - significant.Length);
        significant = significant.TrimEnd('0');
        var written = significant.Length > 1 ? $"{significant[0]}.{significant[1..]}" : significant;
        return $"{(negative ? "-" : string.Empty)}{written}e{(power >= 0 ? "+" : "-")}{Math.Abs(power)}";
    }

    /// <summary>The canonical text of a number past the safe range a value holds, or null.</summary>
    private static string? Number(JsonValue value)
    {
        if (value.TryGetValue(out HeldNumber? held))
        {
            return held.Text;
        }

        if (value.TryGetValue(out JsonElement element))
        {
            return element.ValueKind == JsonValueKind.Number ? Text(element.GetRawText()) : null;
        }

        if (value.TryGetValue(out BigInteger big))
        {
            return Integer(big);
        }

        if (value.TryGetValue(out Int128 wide))
        {
            return Integer((BigInteger)wide);
        }

        if (value.TryGetValue(out UInt128 unsignedWide))
        {
            return Integer((BigInteger)unsignedWide);
        }

        if (value.TryGetValue(out long integer))
        {
            return Integer(integer);
        }

        if (value.TryGetValue(out ulong unsigned))
        {
            return Integer(unsigned);
        }

        if (value.TryGetValue(out decimal exact))
        {
            // A fractional one is read as the double its digits parse to, as the Engine reads the same digits in JSON: a
            // cast rounds differently (9007199254740992.9m to 9007199254740994).
            return decimal.Truncate(exact) == exact
                ? Integer(new BigInteger(exact))
                : Double(double.Parse(exact.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture));
        }

        if (value.TryGetValue(out double number))
        {
            return Double(number);
        }

        return value.TryGetValue(out float single) ? Double(single) : null;
    }

    /// <summary>Each value of <paramref name="fields"/>, never the object itself: data and metadata aren't forms.</summary>
    private static JsonObject? Fields(JsonObject? fields)
    {
        if (fields is null)
        {
            return null;
        }

        var written = new JsonObject();
        foreach (var (key, item) in fields)
        {
            written[key] = Value(item);
        }

        return written;
    }

    private static JsonNode? Value(JsonNode? value)
    {
        switch (value)
        {
            case JsonArray items:
                return new JsonArray([.. items.Select(Value)]);
            case JsonObject fields when fields.Count == 1 && Collides(fields.First().Key):
                var (key, inner) = fields.First();
                return new JsonObject { [$"~{key}"] = Value(inner) };
            case JsonObject fields:
                return Fields(fields);
            case JsonValue number when Number(number) is { } text:
                return new JsonObject { [ExactNumber] = text };
            case JsonValue other when other.TryGetValue(out BigInteger big):
                return JsonValue.Create((long)big);
            default:
                return value?.DeepClone();
        }
    }
}
