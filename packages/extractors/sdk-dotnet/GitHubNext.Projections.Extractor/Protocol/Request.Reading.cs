using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace GitHubNext.Projections.Extractor;

public sealed partial class Request
{
    /// <summary>The request's bytes as they were received, when it was read keeping them.</summary>
    private byte[]? received;

    /// <summary>
    /// The request's JSON as it was received, in UTF-8: every field the runner sent, the ones this SDK doesn't model
    /// included, for a tool the extractor runs that reads the request itself, such as the .NET built-ins' helper (give it
    /// as <see cref="ToolCommand.StdinBytes" />). Only a request read with <c>keepReceivedJson: true</c> keeps it
    /// (<see cref="Extractor.Run(Func{Request, Extraction}, bool, Summaries)" />, <see cref="ReadStdin" />, <see cref="Read(Stream, bool)" />):
    /// a request may be large.
    /// </summary>
    /// <exception cref="InvalidOperationException">The request wasn't read keeping it.</exception>
    [JsonIgnore]
    public ReadOnlyMemory<byte> ReceivedJson => received ?? throw new InvalidOperationException(
        "This request wasn't read keeping the JSON it was received as: run the extractor with Extractor.Run(extract, keepReceivedJson: true), or read the request with Request.Read(…, keepReceivedJson: true)");

    /// <summary>
    /// The extractor request on stdin, checked: one this SDK speaks. Fails with the shared message when there is none
    /// (stdin is a terminal), it isn't JSON or a JSON object, or it speaks another protocol version.
    /// </summary>
    /// <param name="keepReceivedJson">Whether to keep the request's JSON as it was received (<see cref="ReceivedJson" />).</param>
    public static Request ReadStdin(bool keepReceivedJson = false)
    {
        if (!Console.IsInputRedirected)
        {
            throw new InvalidOperationException(Messages.NoRequest);
        }

        using var stdin = Console.OpenStandardInput();
        return Read(stdin, keepReceivedJson);
    }

    /// <summary>The extractor request in <paramref name="input"/>, checked as <see cref="ReadStdin"/> checks it.</summary>
    /// <param name="input">The request's JSON.</param>
    /// <param name="keepReceivedJson">Whether to keep the request's JSON as it was received (<see cref="ReceivedJson" />).</param>
    public static Request Read(Stream input, bool keepReceivedJson = false)
    {
        ArgumentNullException.ThrowIfNull(input);
        return Read(Bounded(input), keepReceivedJson);
    }

    /// <summary>The extractor request <paramref name="json"/>, checked as <see cref="ReadStdin"/> checks it.</summary>
    /// <param name="json">The request's JSON.</param>
    /// <param name="keepReceivedJson">Whether to keep the request's JSON as it was received (<see cref="ReceivedJson" />).</param>
    public static Request Read(string json, bool keepReceivedJson = false) => Read(System.Text.Encoding.UTF8.GetBytes(json), keepReceivedJson);

    private static Request Read(byte[] bytes, bool keepReceivedJson)
    {
        JsonNode? value;
        try
        {
            value = JsonNode.Parse(bytes);
        }
        catch (JsonException error)
        {
            throw new FormatException(Messages.Say(Messages.RequestNotJson, ("error", error.Message)), error);
        }

        if (value is not JsonObject request)
        {
            throw new FormatException(Messages.RequestNotObject);
        }

        var protocolVersion = Contract.ProtocolVersion.ToString(CultureInfo.InvariantCulture);
        if (!request.TryGetPropertyValue("protocolVersion", out var version))
        {
            throw new FormatException(Messages.Say(Messages.RequestNoProtocolVersion, ("protocolVersion", protocolVersion)));
        }

        if (!SpeaksThisProtocol(version))
        {
            throw new FormatException(Messages.Say(
                Messages.RequestProtocolVersion,
                ("version", Words.Quoted(version)),
                ("protocolVersion", protocolVersion)));
        }

        // 0.0 and 0e0 are this protocol's too, which reading the version as an integer wouldn't accept.
        request["protocolVersion"] = Contract.ProtocolVersion;
        var read = request.Deserialize<Request>() ?? throw new FormatException(Messages.RequestNotObject);
        if (keepReceivedJson)
        {
            read.received = bytes;
        }

        return read;
    }

    /// <summary>
    /// Whether <paramref name="version"/> is this protocol's: the number 0, however JSON writes it (<c>0.0</c>,
    /// <c>0e10</c>), every digit before its exponent 0. Read as a double, <c>1e-400</c> would be 0 too.
    /// </summary>
    private static bool SpeaksThisProtocol(JsonNode? version) =>
        version is JsonValue number
        && number.TryGetValue<JsonElement>(out var element)
        && element.ValueKind == JsonValueKind.Number
        && element.GetRawText().Split('e', 'E')[0].All(digit => digit is '0' or '.' or '-');

    /// <summary>All of <paramref name="input"/>, failing past the most a request may hold.</summary>
    private static byte[] Bounded(Stream input)
    {
        const long most = Contract.MaxRequestBytes;
        using var buffer = new MemoryStream();
        var chunk = new byte[Limits.ReadChunkBytes];
        int read;
        while ((read = input.Read(chunk)) > 0)
        {
            if (buffer.Length + read > most)
            {
                throw new InvalidDataException($"The extractor request on stdin is over {most} bytes, the most it holds");
            }

            buffer.Write(chunk, 0, read);
        }

        return buffer.ToArray();
    }
}
